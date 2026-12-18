import { test, expect, vi } from 'vitest'
import { database, table } from '../packages/db/src/index'
import { live } from '../packages/reactive/src/index'
type Entry = { id: number; team: IDBValidKey; stage: number; tick: number }
const schema = table<Entry>().primaryKey('id').index(['team', 'stage', 'tick'])
const make = () => database(crypto.randomUUID(), { version: 1, tables: { items: schema } })
test('prefix bounds include every suffix and exclude adjacent groups', async () => {
  const db = make()
  const groups = [
    'a',
    'a\0',
    0,
    Number.MIN_VALUE,
    1,
    2,
    Infinity,
    new Date(1),
    new Date(2),
    [1],
    [1, 0],
    new Uint8Array([1]),
    new Uint8Array([1, 0]),
  ]
  await db.items.bulkPut(
    groups.flatMap((team, i) =>
      [1, 2, 3].map((stage) => ({ team, stage, id: i * 3 + stage, tick: 0 })),
    ),
  )
  for (const team of groups) {
    const q = db.items.where({ team })
    expect(q.explain().index).toBe('team+stage+tick')
    expect((await q.toArray()).map((row) => row.stage)).toEqual([1, 2, 3])
    expect(
      (await q.between('stage', 1, 2, { openLow: true }).toArray()).map((row) => row.stage),
    ).toEqual([2])
    expect((await q.where({ stage: 2 }).first())?.stage).toBe(2)
  }
  expect(await db.items.between('team', 1, 2).count()).toBe(6)
  expect(await db.items.between('team', 2, undefined).count()).toBeGreaterThan(3)
  expect(await db.items.between('team', undefined, 0).count()).toBe(3)
  db.close()
})
test('a blocked upgrade reports the blocker and reconnects after version change', async () => {
  const db = make(),
    name = db.name
  const hold = await db.open()
  hold.onversionchange = null
  const blocked = vi.fn(() => hold.close())
  const db2 = database(name, { version: 2, tables: { items: schema }, blocked })
  await db2.open()
  expect(blocked).toHaveBeenCalledOnce()
  db.close()
  db2.close()
})
test('schema and key errors fail without publishing partial rows', async () => {
  const db = make(),
    sample = { team: 'dev', stage: 1, tick: 0, id: 1 }
  expect(() => database('db', { version: 0, tables: { items: schema } })).toThrow()
  // @ts-expect-error The public close method is reserved at compile time too.
  expect(() => database('db', { version: 1, tables: { close: schema } })).toThrow()
  expect(() => schema.index(['team', 'stage', 'tick'])).toThrow()
  await db.items.bulkPut([])
  await expect(
    db.transaction(['items'], (tx) => {
      tx.items.add(sample)
      throw Error('abort')
    }),
  ).rejects.toThrow('abort')
  await expect(
    db.items.bulkPut([sample, { ...sample, id: 2, team: (() => null) as any }]),
  ).rejects.toMatchObject({ name: 'DataCloneError' })
  expect(await db.items.count()).toBe(0)
  const proto = IDBObjectStore.prototype
  const fake = vi.spyOn(proto, 'put').mockImplementationOnce(() => {
    throw new DOMException('Full', 'QuotaExceededError')
  })
  await expect(db.items.put(sample)).rejects.toMatchObject({ name: 'QuotaExceededError' })
  fake.mockRestore()
  await db.items.put(sample)
  await expect(db.items.update(1, (async () => sample) as any)).rejects.toThrow('synchronous')
  const control = new AbortController()
  control.abort()
  await expect(db.items.toArray(control.signal)).rejects.toThrow()
  const alt = database(db.name, { version: 1, tables: { items: schema.index('tick') } })
  await expect(alt.open()).rejects.toThrow('index')
  const newSchema = table<Entry>().primaryKey('stage')
  await expect(database(db.name, { version: 2, tables: { items: newSchema } }).open()).rejects.toThrow(
    'drop',
  )
  const upgrade = database(db.name, { version: 2, tables: { items: newSchema }, drop: ['items'] })
  expect(await upgrade.items.count()).toBe(0)
  upgrade.close()
})
test('manual refresh, out-of-band writes, missed revisions and cancellation', async () => {
  const db = make(),
    q = db.items.where({ team: 'red' })
  const next = vi.fn(),
    error = vi.fn()
  const sub = live(q).subscribe({ next, error })
  await vi.waitFor(() => expect(next).toHaveBeenCalledOnce())
  await db.items.put({ team: 'red', id: 1, stage: 1, tick: 1 })
  await vi.waitFor(() => expect(next.mock.calls.at(-1)?.[0]).toHaveLength(1))
  const native = await db.open()
  await new Promise<void>((resolve) => {
    const tx = native.transaction('items', 'readwrite')
    tx.objectStore('items').clear()
    tx.oncomplete = () => resolve()
  })
  db.refresh()
  await vi.waitFor(() => expect(next.mock.calls.at(-1)?.[0]).toHaveLength(0))
  await db.items.clear()
  sub.unsubscribe()
  const invalid = live(db.items.where({ tick: 0 })).subscribe({ next, error })
  await vi.waitFor(() => expect(error).toHaveBeenCalled())
  invalid.unsubscribe()
  db.close()
})
