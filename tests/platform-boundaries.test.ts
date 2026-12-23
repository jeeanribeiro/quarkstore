import { expect, test, vi } from 'vitest'
import { database, table } from '../packages/db/src/index'
import { backup, discover, importStore, restore } from '../packages/db/src/migrate'
import { live } from '../packages/reactive/src/index'

type Entry = { id: number; n?: number; file?: unknown; group?: IDBValidKey }
const items = table<Entry>().primaryKey('id')
const make = () => database(crypto.randomUUID(), { version: 1, tables: { items } })

test('reconciling a native database requires a bump, destructive index changes require consent', async () => {
  const name = crypto.randomUUID()
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.open(name, 1)
    req.onupgradeneeded = () =>
      req.result.createObjectStore('items', { keyPath: 'id' }).put({ id: 1, n: 2 })
    req.onsuccess = () => {
      req.result.close()
      resolve()
    }
    req.onerror = () => reject(req.error)
  })
  const old = database(name, { version: 1, tables: { items } })
  await expect(old.open()).rejects.toThrow('Missing metadata')
  const future = vi.fn()
  const upgraded = database(name, {
    version: 2,
    tables: { items: items.index('n'), other: items },
    migrations: { 1: future, 3: future },
  })
  expect(await upgraded.items.get(1)).toEqual({ id: 1, n: 2 })
  expect(future).not.toHaveBeenCalled()
  upgraded.close()
  await expect(
    database(name, { version: 2, tables: { ...upgraded.options.tables, more: items } }).open(),
  ).rejects.toThrow('Missing table')
  const tables = { items: items.index('n', { unique: true }), other: items }
  await expect(database(name, { version: 3, tables }).open()).rejects.toThrow(
    "The options of index items.n changed. Add drop: ['items.n'] to rebuild it",
  )
  const changed = database(name, { version: 3, tables, drop: ['items.n'] })
  await expect(changed.items.add({ id: 2, n: 2 })).rejects.toMatchObject({ name: 'ConstraintError' })
  expect(await changed.items.count()).toBe(1)
  changed.close()
})

test('prefix successors support negative numbers, date boundaries, arrays and sliced buffers', async () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: { items: items.index(['group', 'n', 'id']) },
  })
  const keys = [
    -5,
    0,
    5,
    Infinity,
    new Date(1),
    new Date(8640000000000000),
    '',
    new Uint8Array([9, 7]).subarray(1),
    new Uint8Array([8]).buffer,
    [1, 2],
  ]
  await db.items.bulkPut(keys.map((group, id) => ({ id, group, n: 1 })))
  for (const [id, group] of keys.entries()) {
    expect((await db.items.where({ group }).toArray()).map((r) => r.id)).toEqual([id])
    expect(await db.items.where({ group }).between('n', 0, 2, { openHigh: true }).count()).toBe(1)
    expect(await db.items.where({ group }).between('n', 0, 1, { openHigh: true }).count()).toBe(0)
  }
  expect(await db.items.where({ group: 5, n: 1, id: 2 }).count()).toBe(1)
  // Advancing the open lower bound reaches the excluded upper endpoint.
  expect(
    await db.items.between('group', 0, Number.MIN_VALUE, { openLow: true, openHigh: true }).count(),
  ).toBe(0)
  expect(await db.items.between('id', undefined, 3, { openHigh: true }).count()).toBe(3)
  expect(await db.items.between('id', 7, undefined, { openLow: true }).count()).toBe(2)
  expect((await db.items.page()).cursor).toBeUndefined()
  db.close()
})

test('remaining predicates and scan ordering are applied before limits', async () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: { items: items.index('group').index('n') },
  })
  await db.items.bulkPut([0, 1, 3, 2, 4, 5, undefined].map((n, id) => ({ id, n, group: 1 })))
  const q = db.items.where({ group: 1 }).between('n', 1, 4, { openLow: true, openHigh: true })
  expect(q.explain().remaining).toEqual(['n'])
  expect(q.matches({ id: 0, n: 2, group: 1 })).toBe(true)
  expect(q.matches({ id: 0, n: 2, group: 2 })).toBe(false)
  expect(q.matches({ id: 0, group: 1 })).toBe(false)
  expect(db.items.matches({ id: 1 })).toBe(true)
  expect((await q.limit(1).toArray()).map((r) => r.id)).toEqual([2])
  expect(await q.count()).toBe(2)
  const sorted = q.scan().orderBy('n').limit(1)
  expect(sorted.explain().sort).toBe(true)
  expect(await sorted.first()).toMatchObject({ id: 3 })
  await expect(sorted.page()).rejects.toThrow('indexed ordering')
  await expect(db.read('items', (store) => store.transaction.abort())).rejects.toMatchObject({
    name: 'AbortError',
  })
  db.close()
})

test('discovery never creates missing databases and verified imports detect changed records and counts', async () => {
  const a = make(),
    b = make()
  const source = { database: a.name, store: 'items' }
  const map = (value: Entry) => value
  await a.items.put({ id: 1 })
  await expect(discover(b.name)).rejects.toMatchObject({ name: 'AbortError' })
  expect((await indexedDB.databases()).some((d) => d.name === b.name)).toBe(false)
  expect(await discover(a.name)).toEqual([source])
  expect(await discover()).toContainEqual(source)
  for (const chunkSize of [NaN, 0, 10001])
    await expect(importStore(source, b.items, { map, chunkSize })).rejects.toThrow(RangeError)
  let n = 0
  await expect(importStore(source, b.items, { map: (r) => ({ ...r, n: n++ }) })).rejects.toThrow(
    'Verification failed',
  )
  await expect(importStore(source, b.items, { map })).rejects.toThrow('Destination must be empty')
  await b.items.clear()
  await importStore(source, b.items, { map })
  await b.items.put({ id: 2 })
  await expect(importStore(source, b.items, { map, resume: true })).rejects.toThrow('Row count changed')
  expect(await a.items.toArray()).toEqual([{ id: 1 }])
  a.close()
  b.close()
})

test('backup rejects wrong versions, malformed values and unknown tables, and preserves raw binary', async () => {
  const source = make(),
    dest = make()
  const frame = (fields: object) =>
    new TextEncoder().encode(
      JSON.stringify({ format: 'quark/1', version: 1, sequence: 0, name: 'items', ...fields }),
    )
  const end = frame({ end: true })
  for (const fields of [{ sequence: 1 }, { format: 'quark/2' }, { version: 2 }])
    await expect(restore(dest, [frame(fields)])).rejects.toThrow('sequence or version')
  await expect(restore(dest, [end, end])).rejects.toThrow('sequence or version')
  await expect(restore(dest, [frame({ name: '__proto__' })])).rejects.toThrow('Unknown backup table')
  await expect(restore(dest, [frame({ rows: ['bytes', 'Ag==', 'Other'] })])).rejects.toThrow(
    'Invalid backup value',
  )
  await restore(dest, [
    frame({
      rows: [
        'array',
        [
          [
            'object',
            [
              ['id', 7],
              ['file', ['blob', 'AQ==', 'text/plain', 'one.txt', 4]],
            ],
          ],
        ],
      ],
    }),
    frame({ end: true, sequence: 1 }),
  ])
  expect(await ((await dest.items.get(7))?.file as Blob).arrayBuffer()).toEqual(Uint8Array.of(1).buffer)
  await expect(restore(dest, [end])).rejects.toThrow('Destination must be empty')
  await dest.items.clear()
  const file = Uint8Array.of(0, 1, 2, 255).buffer
  await source.items.add({ id: 1, file })
  await restore(dest, backup(source, { chunkSize: 1 }))
  expect((await dest.items.get(1))?.file).toEqual(file)
  await source.items.put({ id: 1, file: Error('unsupported') })
  await expect(backup(source).next()).rejects.toThrow('Unsupported export type')
  source.close()
  dest.close()
})

test('reconciliation surfaces a failed revision read and a later commit recovers the query', async () => {
  const db = make()
  const failure = Error('metadata unavailable')
  const spy = vi.spyOn(db, 'metadata').mockRejectedValueOnce(failure)
  const q = live(db.items),
    error = vi.fn()
  vi.stubGlobal('BroadcastChannel', undefined)
  const sub = q.subscribe({ next: () => {}, error })
  try {
    await vi.waitFor(() => expect(error).toHaveBeenCalledWith(failure))
    await db.items.put({ id: 2 })
    await vi.waitFor(() => expect(q.getSnapshot()).toEqual({ loading: false, data: [{ id: 2 }] }))
  } finally {
    sub.unsubscribe()
    spy.mockRestore()
    vi.unstubAllGlobals()
    db.close()
  }
})
