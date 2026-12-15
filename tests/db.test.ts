import { expect, test } from 'vitest'
import { database, table } from '../packages/db/src/index'
interface Task {
  id: number
  project: string
  status: 'open' | 'done'
  time: number
  title: string
  data?: unknown
}
const tasks = table<Task>()
  .primaryKey('id', { autoIncrement: true })
  .index('status')
  .index(['project', 'status', 'time'])
  .index('title', { unique: true })
const item = (id: number): Task => ({
  id,
  project: 'a',
  status: 'open',
  time: id % 3,
  title: String(id),
})
const define = (name = crypto.randomUUID() as string) =>
  database(name, { version: 1, tables: { tasks, archive: tasks } })
test('indexed plans, ranges and stable bidirectional pages', async () => {
  const db = define(),
    rows = Array.from({ length: 65 }, (_, i) => item(i + 1))
  await db.tasks.bulkPut([...rows, { ...item(0), project: 'aa' }])
  const q = db.tasks.where({ project: 'a', status: 'open' }).orderBy('time', 'desc').limit(7)
  expect(q.explain()).toMatchObject({ index: 'project+status+time', direction: 'prev', remaining: [] })
  expect(await q.count()).toBe(7)
  const sorted = rows.sort((a, b) => b.time - a.time || b.id - a.id)
  expect(await q.toArray()).toEqual(sorted.slice(0, 7))
  const all: Task[] = []
  let cursor
  do {
    const page = await q.page(cursor)
    all.push(...page.rows)
    cursor = page.cursor
  } while (cursor)
  expect(all).toEqual(sorted)
  expect(await q.between('time', 1, 2, { openLow: true }).first()).toEqual(sorted[0])
  expect(await db.tasks.between('id', 1, 4, { openHigh: true }).count()).toBe(3)
  expect(await db.tasks.where({ status: 'open' }).count()).toBe(66)
  expect(await db.tasks.count()).toBe(66)
  await expect(db.tasks.where({ time: 1 }).toArray()).rejects.toThrow('scan')
  expect(await db.tasks.where({ time: 1 }).scan().count()).toBe(22)
  await expect(db.tasks.orderBy('time').toArray()).rejects.toThrow('scan')
  expect(await db.tasks.orderBy('time').scan().limit(2).toArray()).toHaveLength(2)
  expect(() => q.limit(0)).toThrow()
  db.close()
})
test('independent writes, generated keys, structured clone and atomic rollback', async () => {
  const db = define()
  const { id, ...input } = item(1)
  expect(
    await db.tasks.add({ ...input, data: [new Date(1), new Uint8Array([1]), new Blob(['x'])] }),
  ).toBe(id)
  const result = await Promise.allSettled([
    db.tasks.put(item(2)),
    db.tasks.add(item(1)),
    db.tasks.put(item(3)),
  ])
  expect(result.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled'])
  await expect(
    db.transaction(['archive', 'tasks'], (tx) => {
      tx.archive.add(item(2))
      tx.tasks.add(item(3))
    }),
  ).rejects.toMatchObject({ name: 'ConstraintError' })
  expect(await db.archive.count()).toBe(0)
  await expect(
    db.transaction(['tasks'], async (tx) => {
      tx.tasks.clear()
    }),
  ).rejects.toThrow('synchronous')
  expect(await db.tasks.count()).toBe(3)
  await db.transaction(['tasks', 'archive'], (tx) => {
    tx.archive.put(item(1))
    tx.archive.update(1, (x) => ({ ...x, time: 11 }))
    tx.tasks.delete(2)
  })
  expect((await db.archive.get(1))?.time).toBe(11)
  expect((await db.tasks.getMany([3, 2, 1])).map((x) => x?.id)).toEqual([3, undefined, 1])
  expect(await db.tasks.has(2)).toBe(false)
  await Promise.all(
    Array.from({ length: 15 }, () => db.tasks.update(3, (x) => ({ ...x, time: x.time + 1 }))),
  )
  expect((await db.tasks.get(3))?.time).toBe(15)
  await expect(db.tasks.update(3, () => item(8))).rejects.toThrow('primary')
  expect(await db.tasks.update(4, () => item(4))).toBeUndefined()
  await db.tasks.update(3, () => undefined)
  await db.tasks.bulkDelete([3, 2])
  db.close()
  expect((await db.tasks.get(1))?.data).toMatchObject([
    new Date(1),
    new Uint8Array([1]),
    expect.any(Blob),
  ])
  db.close()
})
test('model-based random batches, schema changes and migration abort', async () => {
  const db = define(),
    name = db.name,
    model = new Map<number, Task>()
  let state = 37
  for (let i = 0; i < 200; i++) {
    state = (state * 16807) % 2147483647
    const key = (state % 40) + 1
    if (state % 3) {
      const row = { ...item(key), time: i }
      await db.tasks.put(row)
      model.set(key, row)
    } else {
      await db.tasks.delete(key)
      model.delete(key)
    }
  }
  expect(await db.tasks.toArray()).toEqual([...model.values()].sort((a, b) => a.id - b.id))
  await expect(database(name, { version: 2, tables: { tasks } }).open()).rejects.toThrow('drop')
  const config = { version: 2, tables: { tasks }, drop: ['archive'] }
  await expect(
    database(name, {
      ...config,
      migrations: {
        2() {
          throw Error('stop')
        },
      },
    }).open(),
  ).rejects.toThrow('stop')
  const updated = database(name, {
    ...config,
    migrations: {
      2(tx) {
        tx.objectStore('tasks').put(item(90))
      },
    },
  })
  expect(await updated.tasks.has(90)).toBe(true)
  await expect(db.open()).rejects.toMatchObject({ name: 'VersionError' })
  updated.close()
})
if (false) {
  const db = define()
  // @ts-expect-error unindexed
  db.tasks.where({ data: true })
  // @ts-expect-error invalid literal
  db.tasks.where({ status: 'bad' })
  // @ts-expect-error wrong primary key type
  db.tasks.get('123')
  // @ts-expect-error missing required fields
  db.tasks.put({ title: 'x' })
  // @ts-expect-error missing table
  db.unknown.get(2)
  // @ts-expect-error wrong index
  table<Task>().primaryKey('id').index('missing')
}
