import { expect, test, vi } from 'vitest'
import { database, table } from '../packages/db/src/index'
import { live, mutation, queryKey } from '../packages/reactive/src/index'

type Item = { id: number; group: string; score: number; label?: string }
const record = (id: number, score = id): Item => ({ id, score, group: 'x' })
const items = table<Item>().primaryKey('id').index('group').index(['group', 'score']).index('score')
const make = () => database(crypto.randomUUID(), { version: 1, tables: { items, other: items } })

test('multi-get preserves order, fractional keys, gaps, copied arguments and independent clones', async () => {
  const db = make()
  await db.items.bulkPut([record(1), record(1.1), record(1.8), record(2), record(4), record(9)])
  const get = vi.spyOn(IDBObjectStore.prototype, 'get'),
    range = vi.spyOn(IDBObjectStore.prototype, 'getAll')
  try {
    expect(await db.items.getMany([])).toEqual([])
    const keys = [1, 2, 3, 4],
      pending = db.items.getMany(keys)
    keys.fill(0)
    expect(await pending).toEqual([record(1), record(2), undefined, record(4)])
    expect(range).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledTimes(4)
    expect(await db.items.getMany([9, 8, 7, 6])).toEqual([record(9), undefined, undefined, undefined])
    expect(await db.items.getMany([1, 2, 3, 4, 5, 6])).toEqual([
      record(1),
      record(2),
      undefined,
      record(4),
      undefined,
      undefined,
    ])
    expect(get).toHaveBeenCalledTimes(4)
    const duplicates = await db.items.getMany([9, 1.1, 2, 9])
    expect(duplicates).toEqual([record(9), record(1.1), record(2), record(9)])
    expect(duplicates[0]).not.toBe(duplicates[3])
    expect(await db.items.getMany(new Array(5))).toEqual(Array(5).fill(undefined))
    const holes = new Array<number>(4)
    holes[0] = 2
    holes[3] = 9
    expect(await db.items.getMany(holes)).toEqual([record(2), undefined, undefined, record(9)])
    await expect(db.items.getMany([1, NaN])).rejects.toMatchObject({ name: 'DataError' })
  } finally {
    get.mockRestore()
    range.mockRestore()
    db.close()
  }
})

test('generated keys, constraint failures and revisions survive the fast path', async () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: {
      items: table<Item>().primaryKey('id', { autoIncrement: true }).index('score', { unique: true }),
    },
  })
  const events: string[] = []
  db.diagnostics.add((e) => events.push(e.type))
  const input = { score: 1, group: 'x' }
  expect(await db.items.put(input)).toBe(1)
  expect(input).not.toHaveProperty('id')
  const outcomes = await Promise.allSettled([
    db.items.add(input),
    db.items.put({ ...input, score: 2 }),
    db.items.add({ ...input, score: 3 }),
  ])
  expect(outcomes.map((p) => (p.status === 'fulfilled' ? p.value : p.reason.name))).toEqual([
    'ConstraintError',
    2,
    3,
  ])
  expect(await db.metadata('revision')).toBe(3)
  expect(events).toContain('abort')
  expect(events.filter((e) => e === 'commit')).toHaveLength(3)
  const real = IDBObjectStore.prototype.put
  const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    value,
    key,
  ) {
    if (this.name === '$quark') throw Error('metadata failure')
    return real.call(this, value, key)
  })
  try {
    await expect(db.items.put({ ...input, score: 4 })).rejects.toThrow('metadata failure')
  } finally {
    spy.mockRestore()
  }
  expect(await db.items.count()).toBe(3)
  expect(await db.metadata('revision')).toBe(3)
  expect(await db.items.delete(2)).toBeUndefined()
  expect(await db.items.clear()).toBeUndefined()
  expect(await db.items.count()).toBe(0)
  db.close()
})

test('one committed patch for multiple commands, stable primary tie breaking and bounded refills', async () => {
  const db = make()
  await db.items.bulkPut([record(1, 9), record(2, 8), record(3, 7), record(4, 6)])
  const query = db.items.where({ group: 'x' }).orderBy('score', 'desc').limit(3)
  const spy = vi.spyOn(query, 'toArray'),
    result = live(query)
  expect(result.getServerSnapshot().loading).toBe(true)
  const seen: Item[][] = []
  const sub = result.subscribe((data) => seen.push(data))
  try {
    await vi.waitFor(() => expect(seen.length).toBe(1))
    await db.transaction(['items', 'other'], (tx) => {
      tx.items.update(1, (r) => ({ ...r, label: 'updated' }))
      tx.items.update(2, (r) => ({ ...r, score: 9 }))
      tx.items.put(record(0, 8))
      tx.other.put(record(8))
    })
    expect(seen).toHaveLength(2)
    expect(seen[0].map((x) => x.id)).toEqual([1, 2, 3])
    expect(seen[0][0].label).toBeUndefined()
    expect(seen[1].map((x) => x.id)).toEqual([2, 1, 0])
    await db.items.put(record(7, 1))
    await db.other.clear()
    await db.items.add({ ...record(5), group: 'y' })
    await db.items.update(5, (r) => ({ ...r, score: 15 }))
    expect(seen).toHaveLength(2)
    await db.items.bulkPut([record(8, 12), record(6, 12)])
    expect(seen.at(-1)?.map((x) => x.id)).toEqual([8, 6, 2])
    expect(spy).toHaveBeenCalledTimes(1)
    await db.items.update(8, (r) => ({ ...r, score: 0 }))
    await vi.waitFor(() => expect(seen.at(-1)?.map((x) => x.id)).toEqual([6, 2, 1]))
    await db.items.bulkDelete([1, 2])
    await vi.waitFor(() => expect(seen.at(-1)?.map((x) => x.id)).toEqual([6, 0, 3]))
    expect(seen.every((list) => list.length === 3)).toBe(true)
    await db.items.bulkPut(Array.from({ length: 70 }, (_, i) => record(i + 20)))
    await vi.waitFor(() => expect(seen.at(-1)?.[0].id).toBe(89))
    expect(spy).toHaveBeenCalledTimes(4)
  } finally {
    sub.unsubscribe()
    db.close()
  }
})

test('reactive range changes, missing index components, custom key types and stale mutations', async () => {
  type Entry = { id: Date; category: string; score?: number }
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: { items: table<Entry>().primaryKey('id').index(['category', 'score']) },
  })
  const r = (n: number, score?: number) => ({ id: new Date(n), category: 'a', score })
  const q = db.items.where({ category: 'a' }).orderBy('score')
  const seen = live(q)
  const observer = vi.fn()
  const sub = seen.subscribe({ next: observer })
  try {
    await vi.waitFor(() => expect(observer).toHaveBeenCalledTimes(1))
    await db.items.put(r(1))
    await db.items.put(r(2, NaN))
    expect(observer).toHaveBeenCalledTimes(1)
    await db.items.bulkPut([r(1, 1), r(2, 1), r(3, 2)])
    expect(seen.getSnapshot().data).toEqual(await q.toArray())
    await db.items.delete(new Date(1))
    expect(seen.getSnapshot().data).toEqual([r(2, 1), r(3, 2)])
    await db.items.update(new Date(3), (row) => ({ ...row, score: undefined }))
    expect(seen.getSnapshot().data).toEqual([r(2, 1)])
    expect(queryKey(db.items.where({ id: new Date(1) }))).not.toBe(
      queryKey(db.items.where({ id: new Date(2) })),
    )
    const binary = database('keys', {
      version: 1,
      tables: { data: table<{ id: IDBValidKey }>().primaryKey('id') },
    })
    expect(queryKey(binary.data.where({ id: new Uint8Array([1, 2]) }))).toBe(
      queryKey(binary.data.where({ id: new Uint8Array([1, 2]).buffer })),
    )
  } finally {
    sub.unsubscribe()
    db.close()
  }
  const m = mutation(async (value: Promise<number>) => value)
  let resolve!: (n: number) => void, reject!: (e: Error) => void
  const first = m.mutate(
    new Promise((r) => {
      resolve = r
    }),
  )
  const second = m.mutate(
    new Promise((_, r) => {
      reject = r
    }),
  )
  await m.mutate(Promise.resolve(3))
  resolve(1)
  reject(Error('obsolete'))
  await expect(first).resolves.toBe(1)
  await expect(second).rejects.toThrow('obsolete')
  expect(m.getStatus()).toEqual({ data: 3, loading: false })
})

test('reconciling dropped messages and external writes without subscriptions leaking', async () => {
  const db = make(),
    reports: string[] = []
  db.diagnostics.add((e) => reports.push(e.detail))
  const q = live(db.items)
  const update = vi.fn()
  const one = q.subscribe(update),
    two = db.observe(() => {})
  const peer = database(db.name, db.options),
    off = peer.observe(() => {})
  const channel = new BroadcastChannel('quark:' + db.name)
  try {
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1))
    channel.postMessage({ revision: 3, changes: [], external: true, sender: 'remote' })
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(2))
    channel.postMessage({ revision: 3, changes: [], external: true, sender: 'remote' })
    channel.postMessage({
      revision: 4,
      changes: [{ table: 'items' }],
      external: true,
      sender: 'remote',
    })
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(3))
    expect(reports.some((e) => e.includes('missed commit'))).toBe(true)
    expect(reports.some((e) => e.includes('remote commit'))).toBe(true)
    db.refresh()
    await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(4))
  } finally {
    one.unsubscribe()
    two()
    off()
    channel.close()
    db.close()
    peer.close()
  }
  db.refresh()
  vi.stubGlobal('BroadcastChannel', undefined)
  const unsub = db.observe(update)
  try {
    db.refresh('items')
    expect(update).toHaveBeenCalledTimes(5)
  } finally {
    unsub()
    vi.unstubAllGlobals()
  }
})

test('a fast first batch cannot permanently disable frame-limited scheduling', async () => {
  vi.stubGlobal('document', {})
  let now = 0,
    gap = 1
  const db = make(),
    timer = vi.spyOn(performance, 'now').mockImplementation(() => (now += gap))
  const cursor = vi.spyOn(IDBObjectStore.prototype, 'openCursor')
  try {
    await db.items.bulkPut([record(1), record(2)])
    gap = 16
    await db.items.put(record(3))
    gap = 1
    await db.items.put(record(4))
    gap = 16
    await db.items.update(1, (r) => ({ ...r, score: 17 }))
    expect(cursor).not.toHaveBeenCalled()
    await db.items.put(record(5))
    await db.items.update(1, (r) => ({ ...r, score: r.score + 1 }))
    expect(cursor).toHaveBeenCalledWith(1)
    expect((await db.items.get(1))?.score).toBe(18)
    expect(await db.metadata('revision')).toBe(6)
  } finally {
    cursor.mockRestore()
    timer.mockRestore()
    vi.unstubAllGlobals()
    db.close()
  }
})

test('a fast dispatcher stops probing even after one isolated slow pair', async () => {
  vi.stubGlobal('document', {})
  let now = 0,
    gap = 1
  const db = make(),
    timer = vi.spyOn(performance, 'now').mockImplementation(() => (now += gap))
  const cursor = vi.spyOn(IDBObjectStore.prototype, 'openCursor')
  try {
    for (let i = 0; i < 8; i++) {
      gap = i === 2 ? 12 : 1
      await db.items.put(record(i))
    }
    gap = 16
    await db.items.put(record(9))
    await db.items.put(record(10))
    await db.items.update(1, (r) => ({ ...r, score: 55 }))
    expect(cursor).not.toHaveBeenCalled()
    expect((await db.items.get(1))?.score).toBe(55)
  } finally {
    cursor.mockRestore()
    timer.mockRestore()
    vi.unstubAllGlobals()
    db.close()
  }
})
