import { expect, test, vi } from 'vitest'
import { database, table } from '../packages/db/src/index'
import { live, queryKey } from '../packages/reactive/src/index'

type Task = {
  id: number
  title: string
  status: 'open' | 'done'
  owner?: string
  starred: boolean
  due: number
  tags: string[]
}
const tasks = table<Task>()
  .primaryKey('id')
  .index('status')
  .index(['status', 'due'])
  .index('tags', { multi: true })
const make = () => database(crypto.randomUUID(), { version: 1, tables: { tasks } })
const row = (id: number): Task => ({
  id,
  title: 'Task ' + (id % 10),
  status: id % 3 ? 'open' : 'done',
  ...(id % 4 && { owner: 'user' + (id % 4) }),
  starred: id % 5 === 0,
  // Long runs of equal keys, so that batches end inside them.
  due: Math.floor(id / 40),
  tags: id % 2 ? ['a', 'b'] : ['b'],
})
const rows = Array.from({ length: 700 }, (_, id) => row(id))
const ids = (input: Task[]) => input.map((r) => r.id)
// IndexedDB order of each query below, computed without the library.
const sorted = (input: Task[], keys: (keyof Task)[], desc: boolean) =>
  [...input].sort((a, b) => {
    for (const k of [...keys, 'id' as const])
      if (a[k] !== b[k]) return (a[k]! < b[k]! ? -1 : 1) * (desc ? -1 : 1)
    return 0
  })

test('a filter sees rows after the index, before the limit and in the order of the query', async () => {
  const db = make()
  try {
    await db.tasks.bulkPut(rows)
    const starred = db.tasks.filter((task) => task.starred)
    expect(ids(await starred.limit(3).toArray())).toEqual([0, 5, 10])
    expect(await starred.count()).toBe(140)
    expect(await starred.limit(5).count()).toBe(5)
    expect(await starred.first()).toEqual(row(0))
    const seen: number[] = []
    const q = db.tasks
      .where({ status: 'done' })
      .orderBy('due', 'desc')
      .filter((task) => {
        seen.push(task.id)
        return task.starred
      })
      .filter((task) => task.owner === 'user1')
    const expected = sorted(
      rows.filter((r) => r.status === 'done' && r.starred && r.owner === 'user1'),
      ['due'],
      true,
    )
    expect(await q.toArray()).toEqual(expected)
    expect(seen.length).toBe(rows.filter((r) => r.status === 'done').length)
    expect(q.explain()).toMatchObject({
      index: 'status+due',
      remaining: ['filter()'],
      suggestions: [],
    })
    // Pages count matching rows and resume behind the last one.
    const first = await q.limit(4).page(),
      second = await q.limit(4).page(first.cursor)
    expect([...first.rows, ...second.rows]).toEqual(expected.slice(0, 8))
    expect(q.matches(expected[0])).toBe(true)
    expect(q.matches({ ...expected[0], starred: false })).toBe(false)
    const removed = await db.tasks.filter((task) => task.title === 'Task 7').deleteAll()
    expect(removed).toBe(70)
    expect(await db.tasks.count()).toBe(630)
  } finally {
    db.close()
  }
})

test('scan() makes every field available to where, between and orderBy', async () => {
  const db = make()
  try {
    await db.tasks.bulkPut(rows)
    const all = db.tasks.scan()
    expect(await all.where({ title: 'Task 3', owner: 'user1' }).toArray()).toEqual(
      rows.filter((r) => r.title === 'Task 3' && r.owner === 'user1'),
    )
    expect(ids(await all.startsWith('title', 'Task 9').limit(2).toArray())).toEqual([9, 19])
    expect(await all.where({ status: 'done' }).orderBy('title', 'desc').limit(2).toArray()).toEqual(
      sorted(
        rows.filter((r) => r.status === 'done'),
        ['title'],
        true,
      ).slice(0, 2),
    )
    expect(() => (db.tasks as any).where({ title: 'Task 3' }).explain()).toThrow(
      'Call scan() or add index title',
    )
  } finally {
    db.close()
  }
})

// A batch that takes 50 ms hands over to a cursor, which has to continue at the same place. The
// emulated cursors are slow, so there are only as many rows as several batches need.
test.each([
  [true, 1],
  [true, 50],
  [false, 1],
  [false, 50],
])(
  'batches keep order, counts and limits with getAllRecords %s and %i ms for each',
  async (native, gap) => {
    const protos = [IDBIndex.prototype, IDBObjectStore.prototype] as any[]
    const originals = protos.map((proto) => proto.getAllRecords)
    const db = make(),
      few = rows.slice(0, 250)
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += gap))
    try {
      if (!native) for (const proto of protos) delete proto.getAllRecords
      await db.tasks.bulkPut(few)
      const test = (r: Task) => r.owner !== 'user2'
      for (const direction of ['asc', 'desc'] as const) {
        const desc = direction === 'desc'
        const cases = [
          [db.tasks.orderBy('id', direction), few, []],
          [db.tasks.between('id', 33, 211).orderBy('id', direction), few.slice(33, 212), []],
          [
            db.tasks.where({ status: 'open' }).orderBy('due', direction),
            few.filter((r) => r.status === 'open'),
            ['due'],
          ],
          [
            db.tasks
              .where({ status: 'open' })
              .between('due', 2, 9, { openLow: true })
              .orderBy('due', direction),
            few.filter((r) => r.status === 'open' && r.due > 2 && r.due <= 9),
            ['due'],
          ],
          [
            db.tasks.where({ status: 'open' }).orderBy('id', direction),
            few.filter((r) => r.status === 'open'),
            [],
          ],
          [db.tasks.orderBy('status', direction), few, ['status']],
          [
            db.tasks.where({ tags: 'a' }).orderBy('id', direction),
            few.filter((r) => r.tags.includes('a')),
            [],
          ],
          [db.tasks.scan().orderBy('title', direction), few, ['title']],
          [
            db.tasks.scan().where({ status: 'done' }).orderBy('title', direction),
            few.filter((r) => r.status === 'done'),
            ['title'],
          ],
          [
            db.tasks
              .scan()
              .where({ status: 'done' })
              .between('id', 90, 220)
              .orderBy('title', direction),
            few.filter((r) => r.status === 'done' && r.id >= 90 && r.id <= 220),
            ['title'],
          ],
          [db.tasks.anyOf('status', ['open', 'done']).orderBy('due', direction), few, ['due']],
        ] as const
        for (const [q, input, keys] of cases) {
          const every = sorted(input as Task[], keys as any, desc),
            expected = every.filter(test),
            filtered = q.filter(test)
          expect(ids(await filtered.toArray())).toEqual(ids(expected))
          expect(await filtered.count()).toBe(expected.length)
          expect(ids(await filtered.limit(45).toArray())).toEqual(ids(expected.slice(0, 45)))
          const visited: Task[] = []
          await q.each((task) => void visited.push(task))
          expect(ids(visited)).toEqual(ids(every))
          visited.length = 0
          await filtered.limit(20).each((task) => void visited.push(task))
          expect(ids(visited)).toEqual(ids(expected.slice(0, 20)))
        }
      }
    } finally {
      clock.mockRestore()
      protos.forEach((proto, i) => originals[i] && (proto.getAllRecords = originals[i]))
      db.close()
    }
  },
)

test('a slow read that sorts in memory still deletes the right rows', async () => {
  const db = make()
  await db.tasks.bulkPut(rows.map((r) => ({ ...r, status: 'done' })))
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += 50))
  try {
    const last = db.tasks.scan().where({ status: 'done' }).orderBy('title', 'desc').limit(5),
      expected = ids(sorted(rows, ['title'], true).slice(0, 5))
    expect(ids(await last.toArray())).toEqual(expected)
    expect(await last.deleteAll()).toBe(5)
    expect(ids(await db.tasks.toArray())).toEqual(ids(rows).filter((id) => !expected.includes(id)))
  } finally {
    clock.mockRestore()
    db.close()
  }
})

test('batches grow while they arrive quickly and a slow one hands over to a cursor', async () => {
  const db = make()
  await db.tasks.bulkPut(rows)
  let now = 0,
    gap = 1
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => (now += gap))
  const batches = vi.spyOn(IDBObjectStore.prototype, 'getAll'),
    index = vi.spyOn(IDBIndex.prototype, 'getAll'),
    cursor = vi.spyOn(IDBIndex.prototype, 'openCursor'),
    primary = vi.spyOn(IDBObjectStore.prototype, 'openCursor')
  const sizes = (spy: typeof batches | typeof index) => spy.mock.calls.map(([, count]) => count)
  try {
    const none = db.tasks.filter(() => false)
    expect(await none.count()).toBe(0)
    // Every batch after the first starts at the last row of the previous one.
    expect(sizes(batches)).toEqual([16, 1025])
    // The next batch should take at most 64 ms.
    gap = 8
    batches.mockClear()
    expect(await none.count()).toBe(0)
    expect(sizes(batches)).toEqual([16, 129, 1025])
    // Any row could complete a query with a limit, so it asks for fewer at a time.
    gap = 1
    batches.mockClear()
    expect(await none.first()).toBeUndefined()
    expect(sizes(batches)).toEqual([4, 17, 65, 257, 1025])
    gap = 50
    batches.mockClear()
    expect(await none.count()).toBe(0)
    expect(new Set(sizes(batches))).toEqual(new Set([16, 17]))
    expect(primary).not.toHaveBeenCalled()
    // One index key cannot be split. Quick reads repeat it with more rows.
    gap = 1
    const open = db.tasks
      .where({ status: 'done' })
      .orderBy('id')
      .filter(() => false)
    expect(await open.count()).toBe(0)
    expect(sizes(index)).toEqual([16, 1040])
    expect(cursor).not.toHaveBeenCalled()
    gap = 50
    index.mockClear()
    const count = vi.fn(() => true)
    expect(await db.tasks.where({ status: 'done' }).orderBy('id').filter(count).count()).toBe(234)
    expect(count).toHaveBeenCalledTimes(234)
    expect(sizes(index)).toEqual([16])
    expect(cursor).toHaveBeenCalledOnce()
  } finally {
    vi.restoreAllMocks()
    clock.mockRestore()
    db.close()
  }
})

test('errors and aborts end a filtered read, and a callback cannot be asynchronous', async () => {
  const db = make()
  try {
    await db.tasks.bulkPut(rows)
    const broken = db.tasks.filter((task) => {
      if (task.id === 30) throw Error('bad row')
      return true
    })
    await expect(broken.toArray()).rejects.toThrow('bad row')
    await expect(db.tasks.filter(async () => true).first()).rejects.toThrow('synchronous')
    await expect(db.tasks.each((async () => {}) as any)).rejects.toThrow('synchronous')
    await expect(
      db.tasks.each((task) => {
        if (task.id === 30) throw Error('stop')
      }),
    ).rejects.toThrow('stop')
    // Several ranges are merged before the callback runs. Its error is not an abort, and other
    // reads of the same moment go on.
    const merged = db.tasks.anyOf('status', ['open', 'done'])
    const [stopped, found] = await Promise.allSettled([
      merged.each(() => {
        throw Error('stop')
      }),
      db.tasks.get(1),
    ])
    expect(stopped).toMatchObject({ status: 'rejected', reason: { message: 'stop' } })
    expect(found).toEqual({ status: 'fulfilled', value: row(1) })
    await expect(merged.each((async () => {}) as any)).rejects.toThrow('synchronous')
    const controller = new AbortController(),
      reason = Error('left the page')
    let visited = 0
    await expect(
      db.tasks.each(() => {
        if (++visited === 5) controller.abort(reason)
      }, controller.signal),
    ).rejects.toBe(reason)
    expect(visited).toBe(16)
    // Inside a transaction the same calls see its own writes, and an error undoes them.
    const count = await db.transaction(['tasks'], async (tx) => {
      tx.tasks.put({ ...row(1), starred: true })
      const found: number[] = []
      await tx.tasks
        .filter((task) => task.starred)
        .limit(3)
        .each((task) => void found.push(task.id))
      return found
    })
    expect(count).toEqual([0, 1, 5])
    await expect(
      db.transaction(['tasks'], async (tx) => {
        tx.tasks.delete(1)
        await tx.tasks
          .filter(() => {
            throw Error('undo')
          })
          .count()
      }),
    ).rejects.toThrow('undo')
    expect(await db.tasks.has(1)).toBe(true)
  } finally {
    db.close()
  }
})

test('live lists follow a filter and tell two apart by source and values', async () => {
  const db = make()
  await db.tasks.bulkPut(rows.slice(0, 20))
  const search = (text: string) => db.tasks.filter((task, text) => task.title.includes(text), text)
  expect(queryKey(search('3'))).toBe(queryKey(search('3')))
  expect(queryKey(search('3'))).not.toBe(queryKey(search('4')))
  expect(queryKey(search('3'))).not.toBe(queryKey(db.tasks.filter(() => true)))
  const reads = vi.fn(),
    result = live(search('3'))
  const sub = result.subscribe({ next: reads, error: reads })
  try {
    await vi.waitFor(() => expect(ids(result.getSnapshot().data)).toEqual([3, 13]))
    await db.tasks.update(4, { title: 'Now 3' })
    await db.tasks.put({ ...row(13), title: 'Gone' })
    expect(ids(result.getSnapshot().data)).toEqual([3, 4])
    // A row that breaks the filter surfaces as an error and heals with the row.
    await db.tasks.put({ ...row(3), title: undefined as never })
    await vi.waitFor(() => expect(result.getSnapshot().error).toBeInstanceOf(TypeError))
    await db.tasks.put(row(3))
    await vi.waitFor(() => expect(result.getSnapshot().error).toBeUndefined())
    expect(ids(result.getSnapshot().data)).toEqual([3, 4])
  } finally {
    sub.unsubscribe()
    db.close()
  }
})

test('every value of a filter that can change its result is part of the live key', async () => {
  const db = make()
  const key = (value: unknown) => queryKey(db.tasks.filter((_, value) => value, value))
  const values = () => [
    new Set([1]),
    new Set([2]),
    new Set(),
    new Map([[1, 2]]),
    new Map([[1, 3]]),
    /a/,
    /a/i,
    /b/,
    new URL('https://a.test/x'),
    new URL('https://a.test/y'),
    {},
    [],
    { a: 1 },
    [['a', 1]],
    5n,
    5,
    '5',
    null,
    undefined,
    new Date(5),
    new Uint8Array([5]),
    new Uint8Array([6]).buffer,
    { nested: new Set(['x']) },
    { nested: new Set(['y']) },
  ]
  const keys = values().map(key)
  expect(new Set(keys).size).toBe(keys.length)
  expect(values().map(key)).toEqual(keys)
  // Nothing tells these apart. A shared result would be wrong without a sign of it.
  class Secret {
    #limit = 1
    get limit() {
      return this.#limit
    }
  }
  expect(() => key(new Secret())).toThrow('Pass plain data')
  const above = function (this: number, task: Task) {
    return task.id > this
  }
  expect(() => live(db.tasks.filter(above.bind(2)))).toThrow('Pass plain data')
  await db.tasks.bulkPut(rows.slice(0, 5))
  expect(ids(await db.tasks.filter(above.bind(2)).toArray())).toEqual([3, 4])
  const byId = (wanted: Set<number>) => db.tasks.filter((task, wanted) => wanted.has(task.id), wanted)
  const [one, two] = [new Set([1]), new Set([2, 3])].map((wanted) => live(byId(wanted)))
  const subs = [one, two].map((result) => result.subscribe(() => {}))
  try {
    await vi.waitFor(() => expect(ids(two.getSnapshot().data)).toEqual([2, 3]))
    expect(ids(one.getSnapshot().data)).toEqual([1])
  } finally {
    for (const sub of subs) sub.unsubscribe()
    db.close()
  }
})

if (false) {
  const db = make()
  // @ts-expect-error an unindexed field needs scan() first
  db.tasks.where({ title: 'x' })
  // @ts-expect-error unknown field
  db.tasks.scan().where({ titel: 'x' })
  // @ts-expect-error IndexedDB cannot compare booleans
  db.tasks.scan().where({ starred: true })
  // @ts-expect-error the value of a test is part of its parameters
  db.tasks.filter((task: Task, text: string) => task.title === text)
  db.tasks.filter((task, text) => task.title === text.trim(), 'x').limit(1)
  // @ts-expect-error the row has no such field
  db.tasks.filter((task) => task.name)
  void db.transaction(
    ['tasks'],
    (tx) => {
      // @ts-expect-error snapshots are read only
      tx.tasks.filter((task) => task.starred).deleteAll()
      return tx.tasks
        .scan()
        .where({ title: 'x' })
        .each((task) => void task.title)
    },
    { mode: 'readonly' },
  )
}
