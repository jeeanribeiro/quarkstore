import { expect, test, vi } from 'vitest'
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
      await tx.tasks.clear()
      throw Error('cancel clear')
    }),
  ).rejects.toThrow('cancel clear')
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
  await db.tasks.update(3, () => null)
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
type Note = { id: number; text: string; done?: boolean }
const plain = table<Note>().primaryKey('id')
const notes = [1, 2, 3].map((id) => ({ id, text: 'note ' + id }))
// Each request of this copy depends on the one before it.
const copy = (tx: IDBTransaction) => {
  const request = tx.objectStore('notes').index('text').openCursor()
  request.onsuccess = () => {
    const cursor = request.result
    if (!cursor) return
    tx.objectStore('docs').put(cursor.value)
    cursor.continue()
  }
}
async function released() {
  const first = database(crypto.randomUUID(), { version: 1, tables: { notes: plain.index('text') } })
  await first.notes.bulkPut(notes)
  first.close()
  return first
}
test('skipping a release still runs each migration on the data it expects', async () => {
  const { name } = await released()
  const latest = database(name, {
    version: 3,
    tables: { docs: plain },
    drop: ['notes'],
    migrations: {
      2: copy,
      3(tx) {
        const store = tx.objectStore('docs'),
          request = store.getAll()
        request.onsuccess = () => {
          for (const row of request.result) store.put({ ...row, done: false })
        }
      },
    },
  })
  expect(await latest.docs.toArray()).toEqual(notes.map((row) => ({ ...row, done: false })))
  expect(Array.from((await latest.open()).objectStoreNames)).toEqual(['$quark', 'docs'])
  latest.close()
})
test('a failing migration also rolls back the migrations that ran before it', async () => {
  const { name, options } = await released()
  const broken = database(name, {
    version: 3,
    tables: { docs: plain },
    drop: ['notes'],
    migrations: {
      2: copy,
      3() {
        throw Error('stop')
      },
    },
  })
  await expect(broken.open()).rejects.toThrow('stop')
  const first = database(name, options)
  expect(await first.notes.toArray()).toEqual(notes)
  first.close()
})
test('a new database can opt out of migrations that read obsolete stores', async () => {
  const later = vi.fn()
  const db = database(crypto.randomUUID(), {
    version: 3,
    tables: { docs: plain },
    drop: ['notes'],
    migrations: { 2: copy, 3: later },
    migrateOnCreate: false,
  })
  expect(await db.docs.count()).toBe(0)
  expect(later).not.toHaveBeenCalled()
  db.close()
})
test('fresh installs run all legacy seed migrations once and in version order', async () => {
  const seed = vi.fn((tx: IDBTransaction) => {
    tx.objectStore('notes').add(notes[0])
  })
  const db = database(crypto.randomUUID(), {
    version: 3,
    tables: { notes: plain },
    migrations: {
      3(tx) {
        const store = tx.objectStore('notes')
        const req = store.get(1)
        req.onsuccess = () => store.put({ ...req.result, done: true })
      },
      1: seed,
    },
  })
  expect(await db.notes.get(1)).toEqual({ ...notes[0], done: true })
  db.close()
  expect(await db.notes.count()).toBe(1)
  expect(seed).toHaveBeenCalledOnce()
  db.close()
})
test('a migration can read a dropped index and write what a dropped constraint would reject', async () => {
  const name = crypto.randomUUID()
  const first = database(name, {
    version: 1,
    tables: { notes: plain.index('text', { unique: true }).index(['text', 'id']) },
  })
  await first.notes.bulkPut(notes)
  first.close()
  const latest = database(name, {
    version: 2,
    tables: { notes: plain },
    drop: ['notes.text', 'notes.text+id'],
    migrations: {
      2(tx) {
        const store = tx.objectStore('notes'),
          request = store.index('text+id').getAll()
        request.onsuccess = () => {
          for (const { id } of request.result) store.put({ id, text: 'same' })
        }
      },
    },
  })
  expect(await latest.notes.toArray()).toEqual(notes.map(({ id }) => ({ id, text: 'same' })))
  expect((await latest.open()).transaction('notes').objectStore('notes').indexNames).toHaveLength(0)
  latest.close()
})
test('a migration can handle its own request error or abort the whole upgrade', async () => {
  const { name, options } = await released()
  const upgrade = (migrate: (tx: IDBTransaction) => void) =>
    database(name, { version: 3, tables: { docs: plain }, drop: ['notes'], migrations: { 2: migrate } })
  await expect(upgrade((tx) => tx.abort()).open()).rejects.toMatchObject({ name: 'AbortError' })
  const first = database(name, options)
  expect(await first.notes.count()).toBe(3)
  first.close()
  const latest = upgrade((tx) => {
    const old = tx.objectStore('notes'),
      repeated = old.add(notes[0])
    repeated.onerror = (event) => {
      event.preventDefault()
      event.stopPropagation()
      // The old table still has to be there for what follows a failed request.
      old.get(1).onsuccess = () => {
        const request = old.get(2)
        request.onsuccess = () => tx.objectStore('docs').put(request.result)
      }
    }
  })
  expect(await latest.docs.toArray()).toEqual([notes[1]])
  expect((await latest.open()).objectStoreNames).not.toContain('notes')
  latest.close()
})
test('an exact index beats a longer one in any order, so no matching row is left out', async () => {
  type Job = { id: number; status: string; due?: number }
  const base = table<Job>().primaryKey('id')
  const rows = [
    { id: 1, status: 'open' },
    { id: 2, status: 'open', due: 5 },
    { id: 3, status: 'done' },
  ]
  for (const jobs of [
    base.index('status').index(['status', 'due']).index('due').index(['due', 'status']),
    base.index(['due', 'status']).index('due').index(['status', 'due']).index('status'),
  ]) {
    const db = database(crypto.randomUUID(), { version: 1, tables: { jobs } })
    await db.jobs.bulkPut(rows)
    const open = db.jobs.where({ status: 'open' })
    expect(open.explain()).toMatchObject({ index: 'status', requires: [] })
    expect(await open.toArray()).toEqual(rows.slice(0, 2))
    expect(await open.count()).toBe(2)
    expect(open.matches(rows[0])).toBe(true)
    expect(db.jobs.between('due', 1, 9).explain()).toMatchObject({ index: 'due', requires: [] })
    expect(open.orderBy('due').explain()).toMatchObject({ index: 'status+due', requires: ['due'] })
    db.close()
  }
  // With no exact index the plan names the fields that a row needs to be found.
  const { jobs } = database(crypto.randomUUID(), {
    version: 1,
    tables: { jobs: base.index(['status', 'due']) },
  })
  expect(jobs.where({ status: 'open' }).explain().requires).toEqual(['due'])
  expect(jobs.where({ id: 1 }).explain().requires).toEqual([])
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
