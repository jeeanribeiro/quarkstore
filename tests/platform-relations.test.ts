import { expect, test, vi } from 'vitest'
import { database, include, list, many, one, summarize, table } from '../packages/db/src/index'
import { live, queryKey } from '../packages/reactive/src/index'

type User = { id: string; name: string; team?: number; active: 0 | 1 }
type Label = { id: number; name: string }
type Task = {
  id: number
  title: string
  status: 'open' | 'done'
  owner?: string
  labels?: number[]
  parent?: number
  rank: number
}
type Comment = { id: number; task: number; author: string; at: number; votes: number }

const make = (name: string = crypto.randomUUID()) =>
  database(name, {
    version: 1,
    tables: {
      users: table<User>().primaryKey('id').index('team'),
      teams: table<{ id: number; name: string }>().primaryKey('id'),
      labels: table<Label>().primaryKey('id').index('name'),
      tasks: table<Task>()
        .primaryKey('id')
        .index('status')
        .index('rank')
        .index('parent')
        .index('labels', { multi: true }),
      comments: table<Comment>().primaryKey('id').index('task').index(['task', 'at']).index('author'),
    },
  })
type DB = ReturnType<typeof make>
const seed = async (db: DB) => {
  await db.teams.bulkPut([
    { id: 1, name: 'Red' },
    { id: 2, name: 'Blue' },
  ])
  await db.users.bulkPut([
    { id: 'ana', name: 'Ana', team: 1, active: 1 },
    { id: 'bo', name: 'Bo', team: 2, active: 0 },
    { id: 'cy', name: 'Cy', active: 1 },
  ])
  await db.labels.bulkPut([
    { id: 1, name: 'bug' },
    { id: 2, name: 'api' },
    { id: 3, name: 'ui' },
  ])
  await db.tasks.bulkPut([
    { id: 1, title: 'One', status: 'open', owner: 'ana', labels: [3, 1], rank: 30 },
    { id: 2, title: 'Two', status: 'open', owner: 'bo', labels: [], rank: 20, parent: 1 },
    { id: 3, title: 'Three', status: 'done', owner: 'ana', labels: [2, 9, 2], rank: 10, parent: 1 },
    { id: 4, title: 'Four', status: 'open', rank: 40 },
    { id: 5, title: 'Five', status: 'open', owner: 'gone', labels: [1], rank: 50 },
  ])
  await db.comments.bulkPut(
    [1, 1, 1, 3, 5].map((task, i) => ({
      id: i + 1,
      task,
      author: ['ana', 'bo', 'ana', 'cy', 'nobody'][i],
      at: 10 - i,
      votes: i,
    })),
  )
}
const board = (db: DB) =>
  include(db.tasks.where({ status: 'open' }).orderBy('id'), {
    user: one(db.users, 'owner'),
    tags: list(db.labels, 'labels'),
    latest: many(db.comments.orderBy('at', 'desc').limit(2), 'task'),
    stats: many(summarize(db.comments, { n: 'count', votes: { sum: 'votes' } }), 'task'),
  })
const track = (db: DB) => {
  const events: string[] = []
  db.diagnostics.add(({ type }) => void events.push(type))
  return () => {
    const seen = events.splice(0)
    return Object.fromEntries(
      ['patch', 'invalidate'].map((type) => [type, seen.filter((e) => e === type).length]),
    )
  }
}

test('one snapshot adds single rows, lists, children and totals to each row', async () => {
  const db = make()
  await seed(db)
  try {
    const rows = await board(db).toArray()
    expect(rows).toEqual([
      {
        id: 1,
        title: 'One',
        status: 'open',
        owner: 'ana',
        labels: [3, 1],
        rank: 30,
        user: { id: 'ana', name: 'Ana', team: 1, active: 1 },
        // The order of the array, not of the keys.
        tags: [
          { id: 3, name: 'ui' },
          { id: 1, name: 'bug' },
        ],
        latest: [
          { id: 1, task: 1, author: 'ana', at: 10, votes: 0 },
          { id: 2, task: 1, author: 'bo', at: 9, votes: 1 },
        ],
        stats: { n: 3, votes: 3 },
      },
      expect.objectContaining({ id: 2, tags: [], latest: [], stats: { n: 0, votes: 0 } }),
      expect.objectContaining({ id: 4, user: undefined, tags: [], latest: [] }),
      expect.objectContaining({ id: 5, user: undefined, tags: [{ id: 1, name: 'bug' }] }),
    ])
    // Every row has the same keys in the same order, whichever relation was missing.
    for (const row of rows.slice(2))
      expect(Object.keys(row).slice(-4)).toEqual(['user', 'tags', 'latest', 'stats'])
    // A repeated key stays repeated and an unknown one is left out.
    const [three] = await include(db.tasks.where({ status: 'done' }), {
      tags: list(db.labels, 'labels'),
    }).toArray()
    expect(three.tags.map((l) => l.id)).toEqual([2, 2])
    // Rows with the same key share one related row. It is read once.
    const get = vi.spyOn(IDBObjectStore.prototype, 'get')
    const all = await include(db.tasks, { user: one(db.users, 'owner') }).toArray()
    expect(all[0].user).toBe(all[2].user)
    expect(get.mock.calls.map(([key]) => key)).toEqual(['ana', 'bo', 'gone'])
    get.mockRestore()
  } finally {
    db.close()
  }
})

test('relations nest, follow filters, read inside transactions and page', async () => {
  const db = make()
  await seed(db)
  try {
    const people = include(db.users, { group: one(db.teams, 'team') })
    const nested = include(db.tasks.orderBy('id'), {
      user: one(people, 'owner'),
      comments: many(include(db.comments.orderBy('id'), { by: one(people, 'author') }), 'task'),
      children: many(db.tasks.orderBy('id'), 'parent'),
      above: one(db.tasks, 'parent'),
    })
    const [first, second] = await nested.toArray()
    expect(first.user?.group?.name).toBe('Red')
    expect(first.comments.map((c) => c.by?.group?.name)).toEqual(['Red', 'Blue', 'Red'])
    expect(first.children.map((t) => t.id)).toEqual([2, 3])
    expect(second.above?.title).toBe('One')
    // A filter on the related rows leaves the others out.
    const active = include(db.tasks, { user: one(db.users.scan().where({ active: 1 }), 'owner') })
    expect((await active.toArray()).map((t) => t.user?.id)).toEqual([
      'ana',
      undefined,
      'ana',
      undefined,
      undefined,
    ])
    const voted = include(db.tasks, {
      good: many(
        db.comments.filter((c) => c.votes > 0),
        'task',
      ),
    })
    expect((await voted.first())?.good.map((c) => c.id)).toEqual([2, 3])
    // Many to many through a multi-entry index: the tasks that carry a label.
    const labels = include(db.labels, { tasks: many(db.tasks, 'labels') })
    expect((await labels.toArray()).map((l) => l.tasks.map((t) => t.id))).toEqual([[1, 5], [3], [1]])
    // A second include adds to the first.
    const twice = include(include(db.tasks, { user: one(db.users, 'owner') }), {
      tags: list(db.labels, 'labels'),
    })
    expect(Object.keys((await twice.first())!)).toEqual(expect.arrayContaining(['user', 'tags']))

    const paged = include(db.tasks.orderBy('rank').limit(2), { user: one(db.users, 'owner') })
    const a = await paged.page(),
      b = await paged.page(a.cursor),
      c = await paged.page(b.cursor)
    expect([a, b, c].map((p) => p.rows.map((t) => [t.id, t.user?.id]))).toEqual([
      [
        [3, 'ana'],
        [2, 'bo'],
      ],
      [
        [1, 'ana'],
        [4, undefined],
      ],
      [[5, undefined]],
    ])
    expect(c.cursor).toBeUndefined()

    // A transaction sees its own writes.
    const name = await db.transaction(['tasks', 'users'], async (tx) => {
      tx.users.update('ana', { name: 'Anna' })
      return (await include(tx.tasks, { user: one(tx.users, 'owner') }).first())?.user?.name
    })
    expect(name).toBe('Anna')
    const snapshot = await db.transaction(
      ['tasks', 'comments'],
      (tx) => include(tx.tasks, { comments: many(tx.comments, 'task') }).toArray(),
      { mode: 'readonly' },
    )
    expect(snapshot.map((t) => t.comments.length)).toEqual([3, 0, 1, 0, 1])
    await expect(
      db.transaction(['tasks'], (tx) => include(tx.tasks, { user: one(db.users, 'owner') }).toArray()),
    ).rejects.toThrow('Add users to the tables of this transaction')
  } finally {
    db.close()
  }
})

test('mistakes surface where the relation is declared or read', async () => {
  const db = make()
  await seed(db)
  try {
    expect(() => include(db.users, { x: many(db.comments as any, 'votes' as never) })).toThrow(
      'Call scan() or add index votes',
    )
    expect(() => include(db.tasks, { user: one(db.users.limit(1), 'owner') })).toThrow(
      'user: one() looks up keys. Use orderBy() and limit() with many()',
    )
    expect(() => include(db.tasks, { tags: list(db.labels.orderBy('name'), 'labels') })).toThrow(
      'tags: list() looks up keys',
    )
    expect(() =>
      summarize(include(db.tasks, { user: one(db.users, 'owner') }) as any, { n: 'count' }),
    ).toThrow('Summarize the rows before including relations')
    const broken = (where: 'get' | 'many' | 'base') => {
      const fail = () => {
        throw Error('bad ' + where)
      }
      return include(where === 'base' ? db.tasks.filter(fail) : db.tasks, {
        user: one(where === 'get' ? db.users.filter(fail) : db.users, 'owner'),
        comments: many(where === 'many' ? db.comments.filter(fail) : db.comments, 'task'),
      })
    }
    for (const where of ['get', 'many', 'base'] as const)
      await expect(broken(where).toArray()).rejects.toThrow('bad ' + where)
    const controller = new AbortController(),
      reason = Error('left')
    await expect(board(db).toArray(AbortSignal.abort(reason))).rejects.toBe(reason)
    const visited = include(
      db.tasks.filter(() => {
        controller.abort(reason)
        return true
      }),
      { user: one(db.users, 'owner') },
    )
    await expect(visited.toArray(controller.signal)).rejects.toBe(reason)
    // The failed reads left the connection usable.
    expect(await board(db).toArray()).toHaveLength(4)
  } finally {
    db.close()
  }
})

test('a key finds its row by the conditions of the relation alone', async () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: {
      users: table<{ id: number; team?: number; age?: number; name: string }>()
        .primaryKey('id')
        .index(['team', 'age']),
      tasks: table<{ id: number; owner: number; labels: number[] }>().primaryKey('id'),
    },
  })
  // The index leaves out a row without an age. The primary key still finds it.
  await db.users.bulkPut([
    { id: 1, team: 1, name: 'Ana' },
    { id: 2, team: 2, name: 'Bo' },
  ])
  await db.tasks.bulkPut([
    { id: 1, owner: 1, labels: [2, 1] },
    { id: 2, owner: 2, labels: [] },
  ])
  const query = include(db.tasks, {
    user: one(db.users.where({ team: 1 }), 'owner'),
    named: one(db.users.scan().where({ name: 'Bo' }), 'owner'),
    all: list(db.users.where({ team: 1 }), 'labels'),
  })
  const names = (rows: Awaited<ReturnType<typeof query.toArray>>) =>
    rows.map((r) => [r.user?.name, r.named?.name, r.all.map((u) => u.name)])
  expect(names(await query.toArray())).toEqual([
    ['Ana', undefined, ['Ana']],
    [undefined, 'Bo', []],
  ])
  expect(query.explain().include).toMatchObject({
    user: { index: null, strategy: 'primary', remaining: ['team'], requires: [] },
    named: { index: null, strategy: 'primary', remaining: ['name'], requires: [] },
  })
  const result = live(query),
    sub = result.subscribe(() => {})
  try {
    await vi.waitFor(() => expect(result.getSnapshot().data).toHaveLength(2))
    await db.users.update(1, { name: 'Anna' })
    await db.users.update(2, { team: 1 })
    expect(names(result.getSnapshot().data)).toEqual([
      ['Anna', undefined, ['Bo', 'Anna']],
      ['Bo', 'Bo', []],
    ])
  } finally {
    sub.unsubscribe()
    db.close()
  }
})

test('without an index all results share one pass over the related table', async () => {
  type Note = {
    id: number
    task?: IDBValidKey
    state: string
    kind: string
    tags: IDBValidKey[]
    at: number
    votes: number
    author: string
  }
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: {
      tasks: table<{ id: IDBValidKey }>().primaryKey('id'),
      people: table<{ id: string; name: string }>().primaryKey('id'),
      notes: table<Note>()
        .primaryKey('id')
        .index('at')
        .index(['state', 'kind'])
        .index('tags', { multi: true }),
    },
  })
  // Keys of every type, and values that look like one of them.
  const keys = [1, 2, '1', 'a', new Date(5), [1, 2], [2, 1], [[1], 'a'], new Uint8Array([1, 2])]
  const loose = [undefined, null, true, Number.NaN, 5, 'date', { id: 1 }, [1, null], [], '[1,2]']
  await db.tasks.bulkPut(keys.map((id) => ({ id })))
  await db.people.bulkPut(['ana', 'bo'].map((id) => ({ id, name: id.toUpperCase() })))
  const values = [...keys, ...loose]
  await db.notes.bulkPut(
    Array.from({ length: 190 }, (_, id) => ({
      id,
      task: values[(id * 7) % values.length],
      state: 'ab'[id % 2],
      kind: 'xyz'[id % 3],
      tags: [values[id % values.length], values[(id * 3) % values.length], 1, 1],
      at: 1000 - id,
      votes: (id * 5) % 11,
      author: ['ana', 'bo', 'gone'][id % 3],
    })) as Note[],
  )
  const { notes, people } = db,
    all = notes.scan(),
    by = { by: one(people, 'author') },
    measures = { n: 'count', votes: { sum: 'votes' }, top: { max: 'votes' } } as const
  const relations = {
    every: many(all, 'task'),
    // The index on the state and the kind finds these. Only the task is left to check.
    some: many(all.where({ state: 'a', kind: 'x' }), 'task'),
    tagged: many(notes.where({ state: 'a', kind: 'x' }), 'tags'),
    newest: many(all.orderBy('at').limit(2), 'task'),
    sorted: many(all.orderBy('votes', 'desc').limit(3), 'task'),
    merged: many(all.anyOf('state', ['b', 'a']).limit(4), 'task'),
    // The key of the row takes the place of a condition on the same field.
    replaced: many(all.where({ task: 1 }), 'task'),
    ordered: many(all.orderBy('task').limit(5), 'task'),
    ranged: many(all.between('task', 1, 'a'), 'task'),
    nested: many(include(all, by), 'task'),
    nestedTags: many(include(notes.where({ state: 'a', kind: 'x' }), by), 'tags'),
    totals: many(summarize(all, measures), 'task'),
    count: many(summarize(all, { n: 'count' }), 'task'),
    few: many(summarize(all.orderBy('votes').limit(3), measures), 'task'),
    groups: many(summarize(all, measures, { by: 'state' }), 'task'),
  }
  const spies = [IDBObjectStore.prototype, IDBIndex.prototype].map((it) => vi.spyOn(it, 'getAll'))
  const reads = () => spies.flatMap((spy) => spy.mock.calls.splice(0).map(([, count]) => count))
  // Batches grow only while they arrive quickly. A slow machine must not add reads here.
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
  try {
    let found = 0
    for (const [name, relation] of Object.entries(relations)) {
      const query = include(db.tasks, { [name]: relation as typeof relations.every })
      reads()
      const rows = await query.toArray()
      // The tasks need one read. A pass takes a few batches, and one for each of two states.
      if (name !== 'ordered') expect(reads().length, name).toBeLessThan(name === 'merged' ? 7 : 5)
      expect(rows).toHaveLength(keys.length)
      for (const row of rows) {
        // One row alone has nobody to share with.
        const alone = await include(db.tasks.where({ id: row.id }), { [name]: relation }).first()
        expect(row, name + ' of ' + String(row.id)).toEqual(alone)
        found += Array.isArray(row[name]) ? row[name].length : 1
      }
      const result = live(query),
        sub = result.subscribe({ next: () => {}, error: () => {} })
      await vi.waitFor(() => expect(result.getSnapshot().data).toEqual(rows))
      sub.unsubscribe()
    }
    expect(found).toBeGreaterThan(300)
    // The pass ends when every result has what it asked for.
    await db.notes.bulkPut(
      Array.from({ length: 2000 }, (_, i) => ({
        ...{ id: 1000 + i, task: keys[i % keys.length], state: 'c', kind: 'x' },
        ...{ tags: [], at: i - 5000, votes: 0, author: 'bo' },
      })) as Note[],
    )
    reads()
    const newest = await include(db.tasks, {
      notes: many(all.orderBy('at').limit(1), 'task'),
    }).toArray()
    expect(reads()).toEqual([undefined, 16])
    expect(newest.map((row) => row.notes.map((note) => note.id - 1000))).toEqual(
      (await db.tasks.toArray()).map((task) => [
        keys.findIndex((key) => !indexedDB.cmp(key as IDBValidKey, task.id)),
      ]),
    )
  } finally {
    clock.mockRestore()
    for (const spy of spies) spy.mockRestore()
    db.close()
  }
})
test('an index on the field finds the rows of each result, also with a range on it', async () => {
  const db = make()
  await seed(db)
  const query = include(db.tasks, { comments: many(db.comments.between('task', 1, 3), 'task') }),
    spy = vi.spyOn(IDBIndex.prototype, 'getAll')
  try {
    const rows = await query.toArray()
    expect(rows.map((row) => row.comments.map((comment) => comment.id))).toEqual([
      [1, 2, 3],
      [],
      [4],
      [],
      [],
    ])
    expect(spy.mock.calls.map(([range]) => (range as IDBKeyRange).lower)).toEqual([1, 2, 3, 4, 5])
  } finally {
    spy.mockRestore()
    db.close()
  }
})
test('live results without an index stay right when a commit adds several rows', async () => {
  const db = make()
  await seed(db)
  const votes = many(db.comments.scan().orderBy('at').limit(2), 'votes'),
    stats = summarize(db.comments.scan(), { n: 'count', last: { max: 'at' } }),
    query = include(db.tasks, { votes, stats: many(stats, 'votes') }),
    result = live(query),
    sub = result.subscribe({ next: () => {}, error: () => {} })
  const settled = () =>
    vi.waitFor(async () => {
      const { data, loading } = result.getSnapshot()
      expect(loading).toBe(false)
      expect(data).toEqual(await query.toArray())
    })
  await settled()
  expect(result.getSnapshot().data?.map((row) => row.stats.n)).toEqual([1, 1, 1, 1, 0])
  // Three new tasks at once need their relations, two of them with rows of their own.
  await db.comments.bulkPut(
    [6, 7, 7].map((v, i) => ({ id: 20 + i, task: 1, author: 'bo', at: i, votes: v })),
  )
  await db.tasks.bulkPut(
    [6, 7, 8].map((id) => ({ id, title: 'New', status: 'open' as const, rank: id })),
  )
  await settled()
  expect(result.getSnapshot().data?.map((row) => row.stats.n)).toEqual([1, 1, 1, 1, 0, 1, 2, 0])
  // Their totals follow the next commit by its difference.
  await db.comments.put({ id: 30, task: 1, author: 'bo', at: 99, votes: 7 })
  await db.comments.delete(21)
  await settled()
  expect(result.getSnapshot().data?.[6].stats).toEqual({ n: 2, last: 99 })
  sub.unsubscribe()
  db.close()
})
test('two includes share a live result only when they mean the same', async () => {
  const db = make()
  const key = (field: 'owner', active = 1 as 0 | 1) =>
    queryKey(include(db.tasks, { user: one(db.users.scan().where({ active }), field) }))
  expect(key('owner')).toBe(key('owner'))
  expect(key('owner')).not.toBe(key('owner', 0))
  expect(key('owner')).not.toBe(queryKey(db.tasks))
  expect(queryKey(board(db))).toBe(queryKey(board(db)))
  db.close()
})

test('live rows follow writes to every table and read only what no commit says', async () => {
  const db = make()
  await seed(db)
  const query = board(db),
    result = live(query),
    published = vi.fn(),
    reads = vi.spyOn(IDBIndex.prototype, 'getAll')
  expect(result.getSnapshot()).toEqual({ data: [], loading: true })
  const sub = result.subscribe(published)
  const row = (id: number) => result.getSnapshot().data.find((t) => t.id === id)!
  try {
    await vi.waitFor(() => expect(result.getSnapshot().loading).toBe(false))
    const events = track(db)
    published.mockClear()
    // The row itself: its relations stay the same objects.
    const before = row(1)
    await db.tasks.update(1, { title: 'Uno' })
    expect(row(1)).toEqual({ ...before, title: 'Uno' })
    expect(row(1).latest).toBe(before.latest)
    expect(row(1).user).toBe(before.user)
    // Only rows that point to the changed row get a new object.
    const other = row(2)
    await db.users.update('ana', { name: 'Anna' })
    expect(row(1).user?.name).toBe('Anna')
    expect(row(2)).toBe(other)
    await db.labels.put({ id: 1, name: 'defect' })
    expect(row(1).tags.map((l) => l.name)).toEqual(['ui', 'defect'])
    expect(row(5).tags.map((l) => l.name)).toEqual(['defect'])
    // A missing row appears once it is written.
    await db.users.put({ id: 'gone', name: 'Back', active: 1 })
    expect(row(5).user?.name).toBe('Back')
    await db.users.delete('gone')
    expect(row(5).user).toBeUndefined()
    // Children and totals of one row change by the difference.
    await db.comments.add({ id: 10, task: 1, author: 'cy', at: 99, votes: 5 })
    expect(row(1).latest.map((c) => c.id)).toEqual([10, 1])
    expect(row(1).stats).toEqual({ n: 4, votes: 8 })
    await db.comments.update(10, { task: 2 })
    // Taking the comment from task 1 leaves a place among its latest two. That takes one small
    // read, and both tasks change together once it is done.
    expect(row(2).latest).toEqual([])
    await vi.waitFor(() => expect(row(2).latest.map((c) => c.id)).toEqual([10]))
    expect(row(2).stats).toEqual({ n: 1, votes: 5 })
    expect(row(1).latest.map((c) => c.id)).toEqual([1, 2])
    expect(row(1).stats).toEqual({ n: 3, votes: 3 })
    expect(result.getSnapshot().data).toEqual(await query.toArray())
    const { invalidate } = events()
    expect(invalidate).toBe(0)

    // A new row reads its own relations and leaves the rest alone.
    reads.mockClear()
    const kept = row(2)
    await db.tasks.add({ id: 6, title: 'Six', status: 'open', owner: 'cy', labels: [2], rank: 60 })
    await vi.waitFor(() => expect(row(6)?.user?.name).toBe('Cy'))
    expect(row(6).tags.map((l) => l.name)).toEqual(['api'])
    expect(row(2)).toBe(kept)
    // Leaving the filter and the table needs no read either.
    await db.tasks.update(6, { status: 'done' })
    await db.tasks.delete(5)
    expect(result.getSnapshot().data.map((t) => t.id)).toEqual([1, 2, 4])
    // Another user for a task: the new owner is not on screen yet.
    await db.tasks.update(4, { owner: 'cy', labels: [1, 2] })
    await vi.waitFor(() => expect(row(4)?.user?.id).toBe('cy'))
    // Now it is, so a second task finds it without a read.
    await db.tasks.update(2, { owner: 'cy' })
    expect(row(2).user).toBe(row(4).user)
    expect(events()).toMatchObject({ invalidate: 0 })
    // Unrelated tables wake nobody.
    published.mockClear()
    await db.teams.update(1, { name: 'Crimson' })
    await db.tasks.update(3, { title: 'Hidden' })
    expect(published).not.toHaveBeenCalled()
    // What a commit does not say has to be read again.
    await db.comments.clear()
    await vi.waitFor(() => expect(row(1).stats).toEqual({ n: 0, votes: 0 }))
    expect(events().invalidate).toBe(1)
    expect(result.getSnapshot().data).toEqual(await query.toArray())
  } finally {
    reads.mockRestore()
    sub.unsubscribe()
    db.close()
  }
})

test('one commit can change a row and its relations together', async () => {
  const db = make()
  await seed(db)
  const people = include(db.users, { group: one(db.teams, 'team') })
  const query = include(db.tasks.orderBy('id'), {
    user: one(people, 'owner'),
    comments: many(include(db.comments.orderBy('id'), { by: one(people, 'author') }), 'task'),
    counts: many(summarize(db.comments, { n: 'count' }, { by: 'author' }), 'task'),
  })
  const result = live(query),
    states: unknown[] = []
  const sub = result.subscribe((rows) => states.push(rows))
  try {
    await vi.waitFor(() => expect(states).toHaveLength(1))
    await db.transaction(['tasks', 'users', 'comments', 'teams'], (tx) => {
      tx.teams.put({ id: 3, name: 'Green' })
      tx.users.put({ id: 'di', name: 'Di', team: 3, active: 1 })
      tx.users.update('ana', { team: 2 })
      tx.tasks.put({ id: 7, title: 'Seven', status: 'open', owner: 'di', rank: 1 })
      tx.comments.put({ id: 20, task: 7, author: 'di', at: 1, votes: 0 })
      tx.comments.put({ id: 21, task: 1, author: 'di', at: 1, votes: 0 })
      tx.comments.delete(1)
    })
    await vi.waitFor(() => expect(states).toHaveLength(2))
    expect(states[1]).toEqual(await query.toArray())
    const rows = result.getSnapshot().data
    expect(rows.find((t) => t.id === 7)?.user?.group?.name).toBe('Green')
    expect(rows[0].user?.group?.name).toBe('Blue')
    // A related row that several rows show is one object with one new version.
    expect(rows[0].user).toBe(rows[2].user)
    // A change two tables away reaches every place.
    await db.teams.update(2, { name: 'Navy' })
    await vi.waitFor(() => expect(states).toHaveLength(3))
    expect(states[2]).toEqual(await query.toArray())
    expect(result.getSnapshot().data[0].comments[0].by?.group?.name).toBe('Navy')
  } finally {
    sub.unsubscribe()
    db.close()
  }
})

test('the last version of a row in a commit decides which rows it belongs to', async () => {
  const db = make()
  await seed(db)
  const follower = include(db.tasks.orderBy('id'), {
    comments: many(db.comments.orderBy('id'), 'task'),
    counts: many(summarize(db.comments, { n: 'count' }), 'task'),
  }).follow()
  try {
    const { revision } = await follower.read(new AbortController().signal)
    // A page of Sync can hold several versions of a row and does not say what they replaced.
    const version = (task?: number) => ({
      table: 'comments',
      key: 9,
      deleted: !task,
      ...(task && { value: { id: 9, task, author: 'ana', at: 1, votes: 0 } }),
    })
    const having = async (...tasks: (number | undefined)[]) => {
      const rows = await follower.apply(tasks.map(version), revision)
      return rows!.filter((t) => t.comments.some((c) => c.id === 9)).map((t) => t.id)
    }
    expect(await having(1, 2)).toEqual([2])
    expect(await having(3, undefined)).toEqual([])
    expect(await having(undefined, 4)).toEqual([4])
  } finally {
    db.close()
  }
})

test('a relation without anything to read arrives with the rows that need it', async () => {
  const db = make()
  await seed(db)
  const query = include(db.tasks.where({ status: 'done' }), {
    children: many(db.tasks.anyOf('status', []), 'parent'),
    count: many(summarize(db.tasks.anyOf('status', []), { n: 'count' }), 'parent'),
  })
  const none = include(db.tasks.anyOf('status', []), { user: one(db.users, 'owner') })
  const results = [live(query), live(none)] as const,
    failed = vi.fn(),
    subs = results.map((result) =>
      (result as (typeof results)[0]).subscribe({ next: () => {}, error: failed }),
    )
  try {
    await vi.waitFor(() => expect(results.every((r) => !r.getSnapshot().loading)).toBe(true))
    await db.tasks.put({ id: 8, title: 'Eight', status: 'done', rank: 1 })
    await vi.waitFor(() =>
      expect(results[0].getSnapshot().data.map((t) => [t.id, t.children, t.count])).toEqual([
        [3, [], { n: 0 }],
        [8, [], { n: 0 }],
      ]),
    )
    expect(results[1].getSnapshot().data).toEqual([])
    expect(failed).not.toHaveBeenCalled()
  } finally {
    for (const sub of subs) sub.unsubscribe()
    db.close()
  }
})

test('a repeated key in a list shows the same related row in every place', async () => {
  const db = make()
  await seed(db)
  const labels = include(db.labels, { tasks: many(summarize(db.tasks, { n: 'count' }), 'labels') })
  const query = include(db.tasks.where({ status: 'done' }), { tags: list(labels, 'labels') })
  const result = live(query),
    sub = result.subscribe(() => {})
  try {
    await vi.waitFor(() => expect(result.getSnapshot().data).toHaveLength(1))
    const tags = () => result.getSnapshot().data[0].tags
    expect(tags().map((l) => [l.id, l.tasks.n])).toEqual([
      [2, 1],
      [2, 1],
    ])
    await db.labels.update(2, { name: 'http' })
    expect(tags().map((l) => [l.name, l.tasks.n])).toEqual([
      ['http', 1],
      ['http', 1],
    ])
    await db.tasks.update(1, { labels: [2] })
    expect(tags().map((l) => l.tasks.n)).toEqual([2, 2])
    expect(tags()[0]).toBe(tags()[1])
    expect(result.getSnapshot().data).toEqual(await query.toArray())
  } finally {
    sub.unsubscribe()
    db.close()
  }
})

test('writes that arrive while a relation is read end in the same result', async () => {
  const db = make(),
    peer = make(db.name)
  await seed(db)
  const query = board(db),
    result = live(query),
    sub = result.subscribe(() => {})
  try {
    await vi.waitFor(() => expect(result.getSnapshot().loading).toBe(false))
    for (let i = 0; i < 30; i++) {
      const target = i % 3 ? db : peer
      void target.tasks.put({
        id: 100 + (i % 7),
        title: 'T' + i,
        status: i % 5 ? 'open' : 'done',
        owner: ['ana', 'bo', 'cy'][i % 3],
        labels: [1 + (i % 3)],
        rank: i,
      })
      void target.comments.put({ id: 200 + i, task: 100 + (i % 7), author: 'bo', at: i, votes: 1 })
      if (i % 4 === 0) await new Promise((resolve) => setTimeout(resolve))
    }
    await db.users.update('bo', { name: 'Bob' })
    await vi.waitFor(async () =>
      expect(result.getSnapshot()).toEqual({ data: await query.toArray(), loading: false }),
    )
  } finally {
    sub.unsubscribe()
    db.close()
    peer.close()
  }
})

test('a failed read of a new relation shows the error and heals with the next commit', async () => {
  const db = make()
  await seed(db)
  let broken = false
  const query = include(db.tasks, {
    comments: many(
      db.comments.filter(() => {
        if (broken) throw Error('bad comment')
        return true
      }),
      'task',
    ),
  })
  const result = live(query),
    sub = result.subscribe({ next: () => {}, error: () => {} })
  try {
    await vi.waitFor(() => expect(result.getSnapshot().data).toHaveLength(5))
    await db.comments.put({ id: 50, task: 8, author: 'ana', at: 1, votes: 1 })
    broken = true
    await db.tasks.put({ id: 8, title: 'Eight', status: 'open', rank: 1 })
    await vi.waitFor(() => expect(result.getSnapshot().error).toMatchObject({ message: 'bad comment' }))
    broken = false
    await db.tasks.update(8, { rank: 2 })
    await vi.waitFor(() => expect(result.getSnapshot().error).toBeUndefined())
    expect(result.getSnapshot().data).toEqual(await query.toArray())
  } finally {
    sub.unsubscribe()
    db.close()
  }
})

test.each([true, false])('reads run together or one after another, serial %s', async (serial) => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    serial,
    tables: {
      users: table<{ id: number }>().primaryKey('id'),
      tasks: table<{ id: number; owner: number }>().primaryKey('id'),
      notes: table<{ id: number; task: number }>().primaryKey('id').index('task'),
    },
  })
  try {
    await db.users.bulkPut([1, 2, 3].map((id) => ({ id })))
    await db.tasks.bulkPut([1, 2, 3, 4].map((id) => ({ id, owner: (id % 3) + 1 })))
    await db.notes.bulkPut([1, 2, 3].map((id) => ({ id, task: 1 })))
    let open = 0,
      most = 0
    const watch = (request: IDBRequest) => {
      most = Math.max(most, ++open)
      request.addEventListener('success', () => open--)
      return request
    }
    const { get, getAll } = { get: IDBObjectStore.prototype.get, getAll: IDBIndex.prototype.getAll }
    const spies = [
      vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: any, key) {
        return watch(get.call(this, key))
      }),
      vi.spyOn(IDBIndex.prototype, 'getAll').mockImplementation(function (this: any, ...args) {
        return watch(getAll.apply(this, args as any)) as any
      }),
    ]
    const rows = await include(db.tasks, {
      user: one(db.users, 'owner'),
      notes: many(db.notes, 'task'),
    }).toArray()
    for (const spy of spies) spy.mockRestore()
    expect(rows.map((r) => [r.user?.id, r.notes.length])).toEqual([
      [2, 3],
      [3, 0],
      [1, 0],
      [2, 0],
    ])
    expect(most).toBe(serial ? 1 : 7)
  } finally {
    db.close()
  }
})

test.each([1, 2, 3, 4])(
  'random edits keep live relations equal to a fresh read, seed %i',
  async (seed) => {
    let state = seed * 104729
    const random = (n: number) => {
      state = (state * 48271) % 2147483647
      return state % n
    }
    const db = make(),
      peer = make(db.name)
    const user = () => 'u' + random(6)
    const task = (id: number): Task => ({
      id,
      title: 't' + random(1000),
      status: random(3) ? 'open' : 'done',
      ...(random(5) && { owner: user() }),
      ...(random(5) && { labels: Array.from({ length: random(4) }, () => random(7)) }),
      ...(random(3) && { parent: random(12) }),
      rank: random(10),
    })
    const comment = (id: number): Comment => ({
      id,
      task: random(14),
      author: user(),
      at: random(8),
      votes: random(5),
    })
    await db.teams.bulkPut([1, 2, 3].map((id) => ({ id, name: 'team' + id })))
    await db.users.bulkPut(
      [0, 1, 2, 3].map((i) => ({ id: 'u' + i, name: 'n' + i, team: i % 4, active: 1 })),
    )
    await db.labels.bulkPut([1, 2, 3, 4].map((id) => ({ id, name: 'l' + id })))
    await db.tasks.bulkPut(Array.from({ length: 10 }, (_, id) => task(id)))
    await db.comments.bulkPut(Array.from({ length: 30 }, (_, id) => comment(id)))
    const people = include(db.users, { group: one(db.teams, 'team') })
    const all = [
      board(db),
      include(db.tasks.orderBy('rank', 'desc').limit(4), {
        user: one(people, 'owner'),
        comments: many(
          include(db.comments.orderBy('at').limit(3), { by: one(people, 'author') }),
          'task',
        ),
        top: many(
          summarize(db.comments, { best: { max: 'votes' }, mean: { average: 'votes' } }),
          'task',
        ),
      }),
      include(
        db.tasks.filter((t) => t.rank > 3),
        {
          children: many(
            include(db.tasks.orderBy('id'), {
              tags: list(db.labels, 'labels'),
              above: one(db.tasks, 'parent'),
            }),
            'parent',
          ),
          by: many(summarize(db.comments, { n: 'count' }, { by: 'author' }), 'task'),
        },
      ),
      include(db.labels, { tasks: many(db.tasks.scan().where({ status: 'open' }), 'labels') }),
      include(
        db.users.filter((u) => u.active),
        {
          group: one(db.teams, 'team'),
          written: many(summarize(db.comments, { n: 'count', first: { min: 'at' } }), 'author'),
        },
      ),
    ]
    const results = all.map((query) => live<unknown>(query as any)),
      subs = results.map((result) => result.subscribe({ next: () => {}, error: () => {} }))
    try {
      for (let i = 0; i < 150; i++) {
        const target = random(4) ? db : peer,
          id = random(14)
        const steps = [
          () => target.tasks.put(task(id)),
          () => target.tasks.update(id, { rank: random(10), owner: user() }),
          () => target.tasks.update(id, { title: 'x' + i }),
          () => target.tasks.delete(id),
          () =>
            target.users.put({ id: user(), name: 'n' + i, team: random(5), active: random(4) ? 1 : 0 }),
          () => target.users.delete(user()),
          () => target.labels.put({ id: random(7), name: 'l' + i }),
          () => target.labels.delete(random(7)),
          () => target.teams.put({ id: random(5), name: 't' + i }),
          () => target.comments.put(comment(random(40))),
          () => target.comments.put(comment(random(40))),
          () => target.comments.bulkDelete([random(40), random(40)]),
          () => target.comments.where({ task: id }).updateAll({ votes: random(9), at: random(8) }),
          () =>
            target.transaction(['tasks', 'users', 'comments', 'labels'], (tx) => {
              tx.tasks.put(task(id))
              tx.comments.put({ ...comment(random(40)), task: id })
              tx.users.put({ id: user(), name: 'm' + i, team: random(5), active: 1 })
              tx.comments.delete(random(40))
              tx.tasks.put(task((id + 1) % 14))
              tx.labels.put({ id: random(7), name: 'm' + i })
            }),
          () => (random(6) ? target.teams.delete(random(5)) : target.comments.clear()),
        ]
        const work = steps[random(steps.length)]()
        if (random(3)) await work
        if (i % 6) continue
        await work
        await vi.waitFor(async () => {
          for (const [k, query] of all.entries())
            expect(results[k].getSnapshot(), 'query ' + k + ' after step ' + i).toEqual({
              data: await query.toArray(),
              loading: false,
            })
        })
      }
      // The reads themselves agree with a plain join over the stored rows.
      const [tasks, users, labels, comments] = await Promise.all([
        db.tasks.toArray(),
        db.users.toArray(),
        db.labels.toArray(),
        db.comments.toArray(),
      ])
      expect(results[0].getSnapshot().data).toEqual(
        tasks
          .filter((t) => t.status === 'open')
          .map((t) => {
            const own = comments.filter((c) => c.task === t.id)
            return {
              ...t,
              user: users.find((u) => u.id === t.owner),
              tags: (t.labels ?? []).flatMap((id) => labels.filter((l) => l.id === id)),
              latest: [...own].sort((a, b) => b.at - a.at || b.id - a.id).slice(0, 2),
              stats: { n: own.length, votes: own.reduce((sum, c) => sum + c.votes, 0) },
            }
          }),
      )
    } finally {
      for (const sub of subs) sub.unsubscribe()
      db.close()
      peer.close()
    }
  },
)

if (false) {
  const db = make()
  const read = async () => {
    const [row] = await board(db).toArray()
    const title: string = row.title,
      user: User | undefined = row.user,
      tags: Label[] = row.tags,
      latest: Comment[] = row.latest,
      stats: { n: number; votes: number } = row.stats
    // @ts-expect-error the owner may be missing
    const name: string = row.user.name
    const query = include(db.tasks, {
      comments: many(include(db.comments, { by: one(db.users, 'author') }), 'task'),
    })
    const author: string | undefined = (await query.first())?.comments[0].by?.name
    const { data }: { data: (Task & { comments: (Comment & { by: User | undefined })[] })[] } =
      live(query).getSnapshot()
    // @ts-expect-error included queries accept the indexed fields of their table only
    query.where({ title: 'x' })
    query.where({ status: 'open' })
    return [title, user, tags, latest, stats, name, author, data]
  }
  void read
  // @ts-expect-error unknown field
  include(db.tasks, { user: one(db.users, 'ownr') })
  // @ts-expect-error a number cannot be the key of a user
  include(db.tasks, { user: one(db.users, 'rank') })
  // @ts-expect-error one key is not a list of keys
  include(db.tasks, { tags: list(db.labels, 'rank') })
  // @ts-expect-error a list of strings cannot hold the keys of a label
  include(db.tasks, { tags: list(db.users, 'labels') })
  // @ts-expect-error votes has no index
  include(db.tasks, { comments: many(db.comments, 'votes') })
  include(db.tasks, { comments: many(db.comments.scan(), 'votes') })
  // @ts-expect-error the summary cannot filter by a field without an index
  include(db.tasks, { n: many(summarize(db.comments, { n: 'count' }), 'votes') })
  // @ts-expect-error the row already has a title
  include(db.tasks, { title: one(db.users, 'owner') })
  // @ts-expect-error relations have no order that a summary could use
  summarize(include(db.tasks, { user: one(db.users, 'owner') }), { n: 'count' })
}
