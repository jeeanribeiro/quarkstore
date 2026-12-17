import { test, expect, vi } from 'vitest'
import { database, table, type Commit } from '../packages/db/src/index'

type Row = { id: number; value: string }
const rows = table<Row>().primaryKey('id')
const row = (id: number) => ({ id, value: String(id) })
const connect = (name = crypto.randomUUID() as string) =>
  database(name, {
    version: 1,
    tables: { publisher: rows, releasePublisher: rows, slowPairs: rows },
  })

test('original table names coexist with internal connection state across reopen', async () => {
  const db = connect()
  try {
    await db.publisher.put(row(1))
    await db.releasePublisher.add(row(2))
    await db.slowPairs.bulkPut([row(3), row(4)])
    db.close()
    expect(await db.publisher.get(1)).toEqual(row(1))
    expect(await db.releasePublisher.get(2)).toEqual(row(2))
    expect(await db.slowPairs.getMany([3, 4])).toEqual([row(3), row(4)])
  } finally {
    db.close()
  }
})

const basic = (name = crypto.randomUUID() as string) =>
  database(name, { version: 1, tables: { tasks: rows } })
test('existing rows advance the revision even when unchanged, independent of listeners', async () => {
  const db = basic()
  try {
    await db.tasks.put(row(1))
    expect(await db.tasks.update(1, (x) => x)).toEqual(row(1))
    expect(await db.metadata('revision')).toBe(2)
    const fn = vi.fn()
    const stop = db.observe(fn)
    try {
      await db.tasks.update(1, (x) => ({ ...x }))
    } finally {
      stop()
    }
    expect(fn).toHaveBeenCalledTimes(1)
    expect(fn.mock.calls[0][0].revision).toBe(3)
    await db.tasks.update(1, (x) => ({ ...x }))
    await db.tasks.update(2, (x) => x)
    await db.tasks.bulkPut([])
    expect(await db.metadata('revision')).toBe(4)
  } finally {
    db.close()
  }
})

test('default observers keep one table marker per nonempty batch in command order', async () => {
  const db = basic(),
    peer = basic(db.name),
    events: Commit[] = []
  const stop = peer.observe((e) => events.push(e))
  try {
    await db.transaction(['tasks'], (tx) => {
      tx.tasks.put(row(1))
      tx.tasks.bulkPut([row(2), row(3)])
      tx.tasks.bulkDelete([2, 3])
      tx.tasks.bulkPut([])
      tx.tasks.add(row(4))
    })
    expect(events).toHaveLength(1)
    expect(events[0].changes.map((c) => c.key ?? c.table)).toEqual([1, 'tasks', 'tasks', 4])
    expect(events[0].changes.slice(1, 3)).toEqual([{ table: 'tasks' }, { table: 'tasks' }])
    expect(await db.tasks.toArray()).toEqual([row(1), row(4)])
  } finally {
    stop()
    db.close()
    peer.close()
  }
})

test('compact notifications coexist with incremental subscribers, hooks and rollback', async () => {
  const db = basic(),
    summary: Commit[] = [],
    detail: Commit[] = []
  const off = db.observe((c) => summary.push(c))
  const fine = db.observe((c) => detail.push(c), { detailed: true })
  try {
    await db.transaction(['tasks'], (tx) => {
      tx.tasks.bulkPut([row(1), row(2)])
      tx.tasks.bulkPut([row(3), row(1)])
      tx.tasks.delete(3)
      tx.tasks.bulkDelete([1, 2])
    })
    expect(summary[0].changes.map((c) => c.key ?? c.table)).toEqual(['tasks', 'tasks', 3, 'tasks'])
    expect(detail[0].changes.map((c) => c.key)).toEqual([1, 2, 3, 1, 3, 1, 2])
    expect(detail[0].revision).toBe(summary[0].revision)
    await expect(
      db.transaction(['tasks'], (tx) => {
        tx.tasks.bulkPut([row(1), row(2)])
        tx.tasks.add(row(1))
      }),
    ).rejects.toMatchObject({ name: 'ConstraintError' })
    expect(summary).toHaveLength(1)
    expect(detail).toHaveLength(1)
    expect(await db.tasks.count()).toBe(0)
    const keys: unknown[] = []
    db.hooks.add((_, c) => keys.push(c.key))
    await db.tasks.bulkPut([row(1), row(2)])
    expect(keys).toEqual([1, 2])
    expect(summary[1].changes.map((c) => c.key)).toEqual(keys)
    expect(detail[1].changes.map((c) => c.key)).toEqual(keys)
    expect(await db.metadata('revision')).toBe(2)
  } finally {
    off()
    fine()
    db.close()
  }
})

test('large local batches retain table invalidation, even in detailed mode', async () => {
  const db = basic(),
    detail: Commit[] = []
  const stop = db.observe((c) => detail.push(c), { detailed: true })
  try {
    await db.tasks.bulkPut(Array.from({ length: 65 }, (_, i) => row(i)))
    expect(detail[0].changes).toEqual([{ table: 'tasks' }])
    expect(await db.tasks.count()).toBe(65)
  } finally {
    stop()
    db.close()
  }
})
