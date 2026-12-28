import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSync } from '@quarkstore/sync'
import { createSyncServer } from '../packages/sync/src/server'
import {
  and,
  BasicIndex,
  collectionOptions,
  count,
  createCollection,
  createLiveQueryCollection,
  createTransaction,
  DbClient,
  eq,
  gt,
  gte,
  inArray,
  IR,
  isNull,
  isUndefined,
  like,
  localOnlyCollectionOptions,
  lt,
  lte,
  or,
} from '@tanstack/db'
import { database, table } from '@quarkstore/db'
import { acceptMutations, quarkStoreCollectionOptions } from '@quarkstore/tanstack-db'

type Task = {
  id: number
  project: string
  status: string
  updated: number
  title: string
  at: Date
  due?: number | null
  tags?: string[]
  pinned?: boolean
}
const task = (id: number, change: Partial<Task> = {}): Task => ({
  id,
  project: 'p' + (id % 5),
  status: id % 2 ? 'open' : 'done',
  updated: id,
  title: 'Task ' + String(id).padStart(4, '0'),
  at: new Date(id),
  ...change,
})
const many = (length: number, change?: (id: number) => Partial<Task>) =>
  Array.from({ length }, (_, id) => task(id, change?.(id)))

let names = 0
const cleanups: (() => unknown)[] = []
const keep = <T extends { cleanup(): unknown }>(collection: T) => {
  cleanups.unshift(() => collection.cleanup())
  return collection
}
afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0)) await cleanup()
})
const connect = (name: string) => {
  const db = database(name, {
    version: 1,
    tables: {
      tasks: table<Task>()
        .primaryKey('id')
        .index(['status', 'updated'])
        .index('due')
        .index('at')
        .index('title')
        .index('tags', { multi: true }),
      projects: table<{ id: string; name: string }>().primaryKey('id'),
      lists: table<{ id: number; steps: number[] }>().primaryKey('id').index('steps'),
    },
  })
  cleanups.push(() => db.close())
  return db
}
async function setup(
  rows: Task[] = many(1000),
  options: { due?: boolean; [option: string]: unknown } = {},
) {
  const db = connect('tanstack-' + ++names)
  await db.tasks.bulkPut(rows)
  const { due = true, ...rest } = options
  const tasks = keep(
    createCollection(quarkStoreCollectionOptions({ table: db.tasks, nullable: { due }, ...rest })),
  )
  return { db, tasks }
}
type Tasks = Awaited<ReturnType<typeof setup>>['tasks']
async function watch(build: (q: any) => any) {
  const live = keep(createLiveQueryCollection(build) as any)
  live.subscribeChanges(() => {})
  await live.preload()
  return live as any
}
const ids = (collection: { toArray: any[] }) => collection.toArray.map(({ id }) => id)
const pause = (ms = 20) => new Promise((done) => setTimeout(done, ms))
const newest = (tasks: Tasks, limit = 5) =>
  watch((q: any) =>
    q
      .from({ t: tasks })
      .where(({ t }: any) => eq(t.status, 'open'))
      .orderBy(({ t }: any) => t.updated, 'desc')
      .limit(limit),
  )
// Another tab saves rows. Its message names the table and not the rows.
async function elsewhere(name: string, work: (store: IDBObjectStore) => void, message = true) {
  const other = await new Promise<IDBDatabase>((done) => {
    const request = indexedDB.open(name)
    request.onsuccess = () => done(request.result)
  })
  const revision = await new Promise<number>((done) => {
    const tx = other.transaction(['tasks', '$quark'], 'readwrite'),
      meta = tx.objectStore('$quark')
    let next = 0
    work(tx.objectStore('tasks'))
    meta.get('revision').onsuccess = (event) => {
      next = ((event.target as IDBRequest).result ?? 0) + 1
      meta.put(next, 'revision')
    }
    tx.oncomplete = () => done(next)
  })
  other.close()
  if (!message) return
  const channel = new BroadcastChannel('quark:' + name)
  channel.postMessage({ sender: 'other', revision, external: true, changes: [{ table: 'tasks' }] })
  setTimeout(() => channel.close(), 50)
}
const transactions = (db: { transaction: unknown }) => vi.spyOn(db as any, 'transaction')
// Counts the rows that IndexedDB delivers from now on.
function delivered() {
  let rows = 0
  for (const { prototype } of [IDBObjectStore, IDBIndex] as any[])
    for (const method of ['get', 'getAll', 'getAllRecords', 'openCursor']) {
      const native = prototype[method]
      vi.spyOn(prototype, method).mockImplementation(function (this: any, ...args: unknown[]) {
        const request = native.apply(this, args)
        if (this.name !== '$quark')
          request.addEventListener('success', () => {
            rows += Array.isArray(request.result) ? request.result.length : +!!request.result
          })
        return request
      })
    }
  return () => rows
}

describe('reads', () => {
  // One row more than a page tells whether another one follows.
  it.each<[name: string, read: number, shown: number, build: (q: any) => any]>([
    ['one key', 1, 1, (q) => q.where(({ t }: any) => eq(t.id, 5))],
    ['two keys', 2, 2, (q) => q.where(({ t }: any) => inArray(t.id, [5, null, 700]))],
    ['the last keys', 5, 5, (q) => q.where(({ t }: any) => gte(t.id, 995))],
    ['a page of keys', 6, 5, (q) => q.orderBy(({ t }: any) => t.id).limit(5)],
    ['lists with a value', 10, 10, (q) => q.where(({ t }: any) => inArray('t5', t.tags))],
    ['text that starts alike', 10, 10, (q) => q.where(({ t }: any) => like(t.title, 'Task 012%'))],
    [
      'a page after others',
      16,
      5,
      (q) =>
        q
          .orderBy(({ t }: any) => t.title, 'desc')
          .limit(5)
          .offset(10),
    ],
    ['a page of rows that all have a value', 3, 2, (q) => q.orderBy(({ t }: any) => t.due).limit(2)],
  ])('no more rows than it needs for %s', async (_, read, shown, build) => {
    const { tasks } = await setup(
      many(1000, (id) => ({ due: id, tags: ['t' + (id % 100)] })),
      { due: false },
    )
    const rows = delivered()
    const live = await watch((q: any) => build(q.from({ t: tasks })))
    expect(live.size).toBe(shown)
    expect(rows()).toBe(read)
  })

  it('one page through an index', async () => {
    const { tasks } = await setup()
    const live = await newest(tasks, 10)
    expect(ids(live)).toEqual([999, 997, 995, 993, 991, 989, 987, 985, 983, 981])
    expect(tasks.size).toBe(10)
  })

  it('the next page when the window moves', async () => {
    const { db, tasks } = await setup()
    const live = await newest(tasks, 10)
    const reads = transactions(db)
    await live.utils.setWindow({ offset: 0, limit: 20 })
    expect(live.size).toBe(20)
    expect(ids(live).at(-1)).toBe(961)
    expect(tasks.size).toBe(20)
    // The rows of the first page and those with its last value are not read again.
    expect(reads).toHaveBeenCalledTimes(1)
    await live.utils.setWindow({ offset: 495, limit: 20 })
    expect(ids(live)).toEqual([9, 7, 5, 3, 1])
  })

  it('all rows that share the last value of a page', async () => {
    const { tasks } = await setup(many(300, (id) => ({ status: 'open', updated: id >> 5 })))
    const live = await watch((q: any) =>
      q
        .from({ t: tasks })
        .where(({ t }: any) => eq(t.status, 'open'))
        .orderBy(({ t }: any) => t.updated)
        .orderBy(({ t }: any) => t.id, 'desc')
        .limit(3),
    )
    expect(ids(live)).toEqual([31, 30, 29])
    expect(tasks.size).toBe(32)
    await live.utils.setWindow({ offset: 30, limit: 4 })
    expect(ids(live)).toEqual([1, 0, 63, 62])
  })

  it('pages in the order of dates and text', async () => {
    const { tasks } = await setup()
    const dates = await watch((q: any) =>
      q
        .from({ t: tasks })
        .where(({ t }: any) => gte(t.at, new Date(500)))
        .orderBy(({ t }: any) => t.at)
        .limit(3),
    )
    expect(ids(dates)).toEqual([500, 501, 502])
    await dates.utils.setWindow({ offset: 0, limit: 6 })
    expect(ids(dates)).toEqual([500, 501, 502, 503, 504, 505])
    expect(tasks.size).toBe(6)
    const titles = await watch((q: any) =>
      q
        .from({ t: tasks })
        .orderBy(({ t }: any) => t.title, 'desc')
        .limit(4),
    )
    expect(ids(titles)).toEqual([999, 998, 997, 996])
    expect(tasks.size).toBe(10)
  })

  it('every match when the order of the text is not the one of the index', async () => {
    const { tasks } = await setup(many(6, (id) => ({ title: ['b', 'B', 'a', 'Z', 'ä', 'z'][id] })))
    const live = await watch((q: any) =>
      q
        .from({ t: tasks })
        .orderBy(({ t }: any) => t.title, { stringSort: 'locale', locale: 'en' })
        .limit(3),
    )
    expect(live.toArray.map(({ title }: Task) => title)).toEqual(['a', 'ä', 'b'])
    expect(tasks.size).toBe(6)
  })

  it('every match when no index has the order', async () => {
    const { tasks } = await setup()
    const live = await watch((q: any) =>
      q
        .from({ t: tasks })
        .where(({ t }: any) => eq(t.status, 'open'))
        .orderBy(({ t }: any) => t.project)
        .limit(2),
    )
    expect(ids(live)).toEqual([5, 15])
    expect(tasks.size).toBe(500)
  })

  it('rows without a value for the order', async () => {
    const rows = many(100, (id) => (id % 4 ? { due: id } : id % 8 ? { due: null } : {}))
    const { tasks } = await setup(rows)
    const order = (nulls: 'first' | 'last') =>
      watch((q: any) =>
        q
          .from({ t: tasks })
          .orderBy(({ t }: any) => t.due, { direction: 'asc', nulls })
          .limit(3),
      )
    const last = await order('last')
    expect(ids(last)).toEqual([1, 2, 3])
    // They come after the last page, so the first one does not need them.
    expect(tasks.size).toBe(3)
    await last.utils.setWindow({ offset: 73, limit: 4 })
    expect(ids(last)).toEqual([98, 99, 0, 4])
    await last.utils.setWindow({ offset: 98, limit: 9 })
    expect(ids(last)).toEqual([92, 96])
    const first = await order('first')
    expect(ids(first)).toEqual([0, 4, 8])
    await first.utils.setWindow({ offset: 24, limit: 3 })
    expect(ids(first)).toEqual([96, 1, 2])
  })

  it('the rows without a value once for both directions', async () => {
    const { tasks } = await setup(many(100, (id) => (id % 4 ? { due: id } : {})))
    const rows = delivered()
    const order = (direction: 'asc' | 'desc') =>
      watch((q: any) =>
        q
          .from({ t: tasks })
          .orderBy(({ t }: any) => t.due, { direction, nulls: 'first' })
          .limit(26),
      )
    expect(ids(await order('asc')).slice(24)).toEqual([96, 1])
    expect(ids(await order('desc')).slice(24)).toEqual([96, 99])
    // Each page has 26 rows and one more. No index has the others, so they take all 100 rows once.
    expect(rows()).toBeLessThan(2 * 27 + 2 * 100)
  })

  it('what each of two queries needs, whatever the other one has read', async () => {
    const { db, tasks } = await setup(
      many(80, (id) => ({
        status: ['open', 'done', 'later'][id % 3],
        updated: (id * 7) % 20,
        at: new Date((id * 13) % 80),
        title: 'bBaZäz'[id % 6] + id,
        ...(id % 4 ? { due: (id * 11) % 30 } : id % 8 ? { due: null } : {}),
      })),
    )
    const memory = keep(
      createCollection(
        localOnlyCollectionOptions({
          getKey: (row: Task) => row.id,
          initialData: await db.tasks.toArray(),
          autoIndex: 'eager',
          defaultIndexType: BasicIndex,
        }),
      ),
    )
    const status = (value: string) => (t: any) => eq(t.status, value),
      late = (t: any) => and(eq(t.status, 'open'), gte(t.updated, 10))
    const queries: [limit: number, name: string, options?: object, filter?: (t: any) => any][] = [
      [3, 'id'],
      [3, 'id', { direction: 'desc' }],
      [9, 'id'],
      [3, 'at'],
      [3, 'due', { nulls: 'first' }],
      [3, 'due', { nulls: 'last' }],
      [100, 'due', { nulls: 'first' }],
      [100, 'due', { nulls: 'last' }],
      [3, 'title', { stringSort: 'lexical' }],
      [3, 'title', { stringSort: 'locale', locale: 'en' }],
      [3, 'updated', {}, status('open')],
      [3, 'updated', {}, status('done')],
      [3, 'updated', {}, late],
      [100, 'updated', {}, late],
    ]
    const open = (source: any, [limit, name, options, filter]: (typeof queries)[number]) => {
      const live = createLiveQueryCollection((q) => {
        const query = q
          .from({ t: source })
          .orderBy(({ t }: any) => t[name], options)
          .limit(limit)
        return filter ? query.where(({ t }: any) => filter(t)) : query
      }) as any
      live.subscribeChanges(() => {})
      return live
    }
    const expected = await Promise.all(
      queries.map(async (query) => {
        const live = open(memory, query),
          rows = ids(live)
        await live.cleanup()
        return rows
      }),
    )
    for (const [i, one] of queries.entries())
      for (const [j, two] of queries.entries()) {
        const first = open(tasks, one),
          second = open(tasks, two)
        await Promise.all([first.preload(), second.preload()])
        expect(ids(second), `${two} with ${one}`).toEqual(expected[j])
        expect(ids(first), `${one} with ${two}`).toEqual(expected[i])
        await first.cleanup()
        await Promise.resolve()
        expect(ids(second), `${two} after ${one}`).toEqual(expected[j])
        await second.cleanup()
      }
    await vi.waitFor(() => expect(tasks.size).toBe(0))
  })

  it.each([
    ['is deleted', (tasks: Tasks) => tasks.delete(2)],
    ['leaves', (tasks: Tasks) => tasks.update(2, (draft) => void (draft.status = 'done'))],
  ])('all pages when a row %s while its page loads', async (_, change) => {
    const { tasks } = await setup(
      many(100, () => ({ status: 'open' })),
      { onUpdate: () => pause(20) },
    )
    // Another query holds a row far behind the page. TanStack DB takes it for the last one.
    await watch((q: any) => q.from({ t: tasks }).where(({ t }: any) => inArray(t.id, [2, 50])))
    const live = keep(
      createLiveQueryCollection((q) =>
        q
          .from({ t: tasks })
          .where(({ t }) => eq(t.status, 'open'))
          .orderBy(({ t }) => t.updated)
          .limit(3),
      ),
    ) as any
    live.subscribeChanges(() => {})
    await Promise.all([live.preload(), change(tasks).when('settled')])
    await vi.waitFor(() => expect(ids(live)).toEqual([0, 1, 3]))
    await live.utils.setWindow({ offset: 0, limit: 8 })
    expect(ids(live)).toEqual([0, 1, 3, 4, 5, 6, 7, 8])
  })

  it('only the matches of a filter without an index', async () => {
    const { tasks } = await setup(many(20, (id) => ({ title: 'x'.repeat(id) })))
    const live = await watch((q: any) =>
      q
        .from({ t: tasks })
        .where(({ t }: any) => or(eq(t.id, 7), eq(t.project, 'p9')))
        .where(({ t }: any) => eq(t.status, 'open')),
    )
    expect(ids(live)).toEqual([7])
    expect(tasks.size).toBe(1)
    // The title has an index, and its length does not.
    const long = await watch((q: any) =>
      q.from({ t: tasks }).where(({ t }: any) => gt(t.title.length, 17)),
    )
    expect(ids(long)).toEqual([18, 19])
    expect(tasks.size).toBe(3)
  })

  it('rows whose list has a value', async () => {
    const { tasks } = await setup(many(100, (id) => (id % 10 ? {} : { tags: ['a', 'b' + id] })))
    const live = await watch((q: any) =>
      q.from({ t: tasks }).where(({ t }: any) => inArray('b50', t.tags)),
    )
    expect(ids(live)).toEqual([50])
    expect(tasks.size).toBe(1)
  })

  // An index has to find what TanStack DB finds in memory, without one row more or less.
  it.each([
    ['numbers', [-Infinity, -1, -0, 0, 1, 1.5, 1e21, Infinity]],
    [
      'text',
      [
        '',
        '1',
        'A',
        'a',
        'a%',
        'a_',
        'ab',
        'a\uffff',
        'a\uffff\uffffb',
        'b',
        '\uffff',
        '\uffff\uffff',
        'ä',
      ],
    ],
    ['dates', [-864e13, -1, 0, 1, 2, 864e13].map((time) => new Date(time))],
  ])('the same %s as in memory', async (kind, values) => {
    type Item = { id: number; value?: number | string | Date | null }
    const rows: Item[] = [
      { id: 0 },
      { id: 1, value: null },
      ...values.map((value, i) => ({ id: i + 2, value })),
    ]
    const db = database('tanstack-' + kind, {
      version: 1,
      tables: { items: table<Item>().primaryKey('id').index('value') },
    })
    cleanups.push(() => db.close())
    await db.items.bulkPut(rows)
    const items = keep(
      createCollection(quarkStoreCollectionOptions({ table: db.items, nullable: { value: true } })),
    )
    const memory = keep(
      createCollection(
        localOnlyCollectionOptions({ getKey: (row: Item) => row.id, initialData: rows }),
      ),
    )
    const compare = async (name: string, build: (q: any) => any) => {
      const [found, expected] = await Promise.all(
        [items, memory].map(async (source) => {
          const live = createLiveQueryCollection((q) => build(q.from({ t: source }))) as any
          live.subscribeChanges(() => {})
          await live.preload()
          const result = { rows: ids(live), loaded: source.size }
          await live.cleanup()
          return result
        }),
      )
      expect(found.rows, name).toEqual(expected.rows)
      await vi.waitFor(() => expect(items.size).toBe(0))
      return found
    }
    const only = async (name: string, filter: (value: any) => any) => {
      const { rows, loaded } = await compare(name, (q) => q.where(({ t }: any) => filter(t.value)))
      expect(loaded, name).toBe(rows.length)
    }
    for (const value of [...values, null, undefined])
      for (const [name, compared] of Object.entries({ eq, gt, gte, lt, lte })) {
        await only(`${name}(field, ${String(value)})`, (field) => compared(field, value))
        await only(`${name}(${String(value)}, field)`, (field) => compared(value, field))
      }
    await only('in', (field) => inArray(field, [values[1], null, values[4], values[1]]))
    await only('two ranges', (field) => and(gte(field, values[1]), lt(field, values[4])))
    await only('the same limits twice', (field) =>
      and(
        and(gt(field, values[1]), gte(field, values[1])),
        and(lt(field, values[4]), lte(field, values[4])),
      ),
    )
    await only('the same limits in the other order', (field) =>
      and(
        and(gte(field, values[1]), gt(field, values[1])),
        and(lte(field, values[4]), lt(field, values[4])),
      ),
    )
    await only('an equal value in a range', (field) => and(eq(field, values[2]), gt(field, values[3])))
    if (kind === 'text')
      for (const pattern of [
        'a%',
        '%',
        'a%%',
        '\uffff%',
        'a\uffff%',
        'a\uffff\uffff%',
        '_',
        'a_',
        '%a',
        'a',
        '',
      ])
        await only(`like ${pattern}`, (field) => like(field, pattern))
    for (const direction of ['asc', 'desc'] as const)
      for (const nulls of ['first', 'last'] as const)
        for (const limit of [1, 3, 5, values.length, 100])
          await compare(`${direction}, nulls ${nulls}, ${limit}`, (q) =>
            q
              .orderBy(({ t }: any) => t.value, { direction, nulls, stringSort: 'lexical' })
              .limit(limit),
          )
  })

  it('nothing for a condition that no row can meet', async () => {
    const { db, tasks } = await setup()
    const reads = transactions(db)
    const live = await watch((q: any) => q.from({ t: tasks }).where(({ t }: any) => inArray(t.id, [])))
    expect(live.size).toBe(0)
    expect(reads).not.toHaveBeenCalled()
  })

  it('only the rows of the other side that a join needs', async () => {
    const { db, tasks } = await setup()
    await db.projects.bulkPut(
      Array.from({ length: 50 }, (_, id) => ({ id: 'p' + id, name: 'Project ' + id })),
    )
    const projects = keep(createCollection(quarkStoreCollectionOptions({ table: db.projects })))
    const live = await watch((q: any) =>
      q
        .from({ t: tasks })
        .join({ p: projects }, ({ t, p }: any) => eq(t.project, p.id))
        .where(({ t }: any) => eq(t.status, 'open'))
        .orderBy(({ t }: any) => t.updated, 'desc')
        .limit(2)
        .select(({ t, p }: any) => ({ id: t.id, project: p?.name })),
    )
    expect(live.toArray).toMatchObject([
      { id: 999, project: 'Project 4' },
      { id: 997, project: 'Project 2' },
    ])
    expect(tasks.size).toBe(2)
    expect(projects.size).toBe(2)
  })

  it('all rows for a total', async () => {
    const { tasks } = await setup()
    const live = await watch((q: any) =>
      q
        .from({ t: tasks })
        .groupBy(({ t }: any) => t.status)
        .select(({ t }: any) => ({ status: t.status, total: count(t.id) })),
    )
    expect(live.toArray).toMatchObject([
      { status: 'done', total: 500 },
      { status: 'open', total: 500 },
    ])
  })

  it('nothing again for a query that others already cover', async () => {
    const { db, tasks } = await setup()
    await newest(tasks, 10)
    const reads = transactions(db)
    await newest(tasks, 10)
    await newest(tasks, 4)
    expect(reads).not.toHaveBeenCalled()
    const all = await watch((q: any) =>
      q.from({ t: tasks }).where(({ t }: any) => eq(t.status, 'open')),
    )
    expect(all.size).toBe(500)
    expect(reads).toHaveBeenCalledTimes(1)
    await newest(tasks, 200)
    await watch((q: any) =>
      q
        .from({ t: tasks })
        .where(({ t }: any) => eq(t.status, 'open'))
        .where(({ t }: any) => gte(t.updated, 900)),
    )
    expect(reads).toHaveBeenCalledTimes(1)
  })

  it('and forgets the rows of a closed query', async () => {
    const { tasks } = await setup()
    const live = await newest(tasks, 10),
      other = await newest(tasks, 3)
    expect(tasks.size).toBe(10)
    await live.cleanup()
    await vi.waitFor(() => expect(tasks.size).toBe(10))
    await other.cleanup()
    await vi.waitFor(() => expect(tasks.size).toBe(0))
  })

  it('again after an error', async () => {
    const { db, tasks } = await setup()
    await newest(tasks, 1)
    const reads = transactions(db).mockRejectedValueOnce(Error('disk'))
    const query = (q: any) => q.from({ t: tasks }).where(({ t }: any) => eq(t.status, 'done'))
    const live = keep(createLiveQueryCollection(query) as any)
    await expect(live.preload()).rejects.toThrow('disk')
    expect((await watch(query)).size).toBe(500)
    expect(reads).toHaveBeenCalledTimes(2)
  })
})

describe('changes', () => {
  it('of the table appear without another read', async () => {
    const { db, tasks } = await setup()
    const live = await newest(tasks)
    const reads = transactions(db)
    await db.tasks.put(task(2001))
    await vi.waitFor(() => expect(ids(live)).toEqual([2001, 999, 997, 995, 993]))
    await db.tasks.update(999, { title: 'New' })
    await vi.waitFor(() => expect(live.toArray[1].title).toBe('New'))
    expect(reads).not.toHaveBeenCalled()
    // It leaves the page, which then needs one more row.
    await db.tasks.update(997, { status: 'done' })
    await db.tasks.delete(995)
    await vi.waitFor(() => expect(ids(live)).toEqual([2001, 999, 993, 991, 989]))
    expect(tasks.has(997)).toBe(false)
  })

  it('beyond the end of a page are left out', async () => {
    const { db, tasks } = await setup()
    const live = await newest(tasks)
    await db.tasks.put(task(2001, { updated: -1 }))
    expect(tasks.has(2001)).toBe(false)
    await db.tasks.delete(999)
    await vi.waitFor(() => expect(ids(live)).toEqual([997, 995, 993, 991, 989]))
  })

  it('that delete a row are seen by a query for all rows', async () => {
    const { db, tasks } = await setup(many(3))
    const live = await watch((q: any) => q.from({ t: tasks }))
    await db.tasks.delete(1)
    await vi.waitFor(() => expect(ids(live)).toEqual([0, 2]))
  })

  it('of many rows at once are read again', async () => {
    const { db, tasks } = await setup()
    const live = await newest(tasks)
    await db.tasks.bulkPut(Array.from({ length: 500 }, (_, i) => task(3001 + 2 * i)))
    await vi.waitFor(() => expect(ids(live)).toEqual([3999, 3997, 3995, 3993, 3991]))
    // The page does not keep everything that was added before its end.
    expect(tasks.size).toBeLessThan(20)
    await db.tasks.clear()
    await vi.waitFor(() => expect(live.size).toBe(0))
    expect(tasks.size).toBe(0)
  })

  it('one by one do not fill the memory', async () => {
    const { db, tasks } = await setup()
    const live = await newest(tasks)
    for (let id = 2001; id < 3001; id += 2) await db.tasks.put(task(id))
    await vi.waitFor(() => expect(ids(live)).toEqual([2999, 2997, 2995, 2993, 2991]))
    expect(tasks.size).toBeLessThan(300)
    await live.utils.setWindow({ offset: 0, limit: 600 })
    expect(live.size).toBe(600)
    expect(ids(live).slice(498, 502)).toEqual([2003, 2001, 999, 997])
  })

  it('of another tab', async () => {
    const { db, tasks } = await setup()
    const live = await newest(tasks),
      all = await watch((q: any) => q.from({ t: tasks }).where(({ t }: any) => eq(t.status, 'done')))
    await elsewhere(db.name, (store) => {
      store.put(task(5001))
      store.put(task(4, { title: 'Theirs' }))
      store.delete(999)
      store.delete(6)
    })
    await vi.waitFor(() => expect(ids(live)).toEqual([5001, 997, 995, 993, 991]))
    expect(all.size).toBe(499)
    expect(tasks.get(4)!.title).toBe('Theirs')
    expect(tasks.has(999)).toBe(false)
  })

  it('that a suspended page has missed', async () => {
    const { db, tasks } = await setup()
    const live = await newest(tasks)
    await elsewhere(db.name, (store) => store.put(task(5001)), false)
    await new Promise((done) => setTimeout(done, 20))
    expect(ids(live)[0]).toBe(999)
    // The next commit here is two revisions later.
    await db.projects.put({ id: 'p1', name: 'One' })
    await vi.waitFor(() => expect(ids(live)[0]).toBe(5001))
  })

  it('that are found when the page comes back', async () => {
    const page = new EventTarget(),
      show = () => page.dispatchEvent(new Event('visibilitychange'))
    vi.stubGlobal('document', page)
    try {
      const { db, tasks } = await setup()
      const live = await newest(tasks)
      await elsewhere(db.name, (store) => store.put(task(5001)), false)
      const reads = transactions(db).mockRejectedValueOnce(Error('disk'))
      show()
      await vi.waitFor(() => expect(tasks.health.hasErrors).toBe(true))
      expect(ids(live)[0]).toBe(999)
      // It tries again, and only once.
      show()
      await vi.waitFor(() => expect(ids(live)[0]).toBe(5001))
      expect(tasks.health.hasErrors).toBe(false)
      show()
      await new Promise((done) => setTimeout(done, 20))
      expect(reads).toHaveBeenCalledTimes(2)
      // A page can close at any time.
      show()
      await live.cleanup()
      await tasks.cleanup()
      const empty = keep(
        createCollection(quarkStoreCollectionOptions({ table: connect('tanstack-new').projects })),
      )
      await empty.preload()
      show()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keep the rows when a read fails, and then recover', async () => {
    const { db, tasks } = await setup()
    const live = await newest(tasks)
    transactions(db).mockRejectedValueOnce(Error('disk'))
    await elsewhere(db.name, (store) => store.put(task(5001)))
    await vi.waitFor(() => expect(tasks.health.failureReason?.errors[0].message).toBe('disk'))
    expect(ids(live)[0]).toBe(999)
    // The next commit tries again, whatever it changes.
    await db.projects.put({ id: 'p1', name: 'One' })
    await vi.waitFor(() => expect(ids(live)[0]).toBe(5001))
    expect(tasks.health.hasErrors).toBe(false)
  })
})

describe('writes', () => {
  it('are confirmed after the commit', async () => {
    const { db, tasks } = await setup()
    const live = await newest(tasks)
    const insert = tasks.insert(task(2001))
    // The row is shown at once, and the table gets it later.
    expect(ids(live)[0]).toBe(2001)
    expect(live.toArray[0].$hasPendingWrites).toBe(true)
    expect(await db.tasks.has(2001)).toBe(false)
    await insert.when('settled')
    expect(await db.tasks.get(2001)).toEqual(task(2001))
    expect(live.toArray[0].$hasPendingWrites).toBe(false)
    await tasks.update(2001, (draft) => void (draft.title = 'Changed')).when('settled')
    expect((await db.tasks.get(2001))!.title).toBe('Changed')
    await tasks.delete(2001).when('settled')
    expect(await db.tasks.has(2001)).toBe(false)
    expect(ids(live)[0]).toBe(999)
  })

  it('several in one IndexedDB transaction', async () => {
    const { db, tasks } = await setup()
    await newest(tasks)
    const commits: number[] = []
    db.observe(({ changes }) => commits.push(changes.length))
    await tasks.insert([task(2001), task(2003), task(2005)]).when('settled')
    await tasks
      .update([2001, 2003], (drafts) => drafts.forEach((draft) => (draft.title = 'New')))
      .when('settled')
    expect(commits).toHaveLength(2)
  })

  it('are taken back when the key exists in the table', async () => {
    const { db, tasks } = await setup()
    const live = await newest(tasks)
    // The collection has not loaded this row, so it cannot know.
    expect(tasks.has(1)).toBe(false)
    const insert = tasks.insert(task(1, { updated: 5000 }))
    expect(ids(live)[0]).toBe(1)
    await expect(insert.when('settled')).rejects.toMatchObject({ name: 'ConstraintError' })
    expect(ids(live)).toEqual([999, 997, 995, 993, 991])
    expect(await db.tasks.get(1)).toEqual(task(1))
  })

  it('are taken back when another tab has deleted the row', async () => {
    const { db, tasks } = await setup()
    const live = await newest(tasks)
    await elsewhere(db.name, (store) => store.delete(999), false)
    const update = tasks.update(999, (draft) => void (draft.title = 'Changed'))
    expect(live.toArray[0].title).toBe('Changed')
    await expect(update.when('settled')).rejects.toThrow('tasks 999 no longer exists')
    expect(await db.tasks.has(999)).toBe(false)
  })

  it('keep the fields that another tab has changed', async () => {
    const { db, tasks } = await setup(many(10, () => ({ due: 3, tags: ['a'] })))
    await newest(tasks)
    await elsewhere(
      db.name,
      (store) => store.put(task(9, { due: 3, tags: ['a'], title: 'Theirs' })),
      false,
    )
    await tasks
      .update(9, (draft) => {
        draft.project = 'mine'
        draft.due = undefined
        delete draft.tags
      })
      .when('settled')
    expect(await db.tasks.get(9)).toEqual(task(9, { title: 'Theirs', project: 'mine' }))
  })

  it('do not save the fields that TanStack DB adds', async () => {
    const { db, tasks } = await setup()
    await newest(tasks)
    const copy = { ...tasks.get(999)!, id: 2001 }
    expect(copy).toHaveProperty('$key', 999)
    await tasks.insert(copy).when('settled')
    await tasks
      .update(2001, (draft) => void Object.assign(draft, { ...copy, title: 'Copy' }))
      .when('settled')
    expect(await db.tasks.get(2001)).toEqual({ ...task(999), id: 2001, title: 'Copy' })
  })

  it('wait for the handler of the app and can be refused', async () => {
    let decide!: (error?: Error) => void
    const { db, tasks } = await setup(many(10), {
      onInsert: () =>
        new Promise<void>((done, fail) => (decide = (error) => (error ? fail(error) : done()))),
      onDelete: () => {
        throw Error('Not allowed')
      },
    })
    await newest(tasks)
    const insert = tasks.insert(task(11))
    await new Promise((done) => setTimeout(done, 10))
    expect(await db.tasks.has(11)).toBe(false)
    decide()
    await insert.when('settled')
    expect(await db.tasks.has(11)).toBe(true)
    const refused = tasks.insert(task(13))
    expect(tasks.has(13)).toBe(true)
    decide(Error('Not allowed'))
    await expect(refused.when('settled')).rejects.toThrow('Not allowed')
    await expect(tasks.delete(9).when('settled')).rejects.toThrow('Not allowed')
    expect(tasks.has(13)).toBe(false)
    expect(tasks.has(9)).toBe(true)
    expect(await db.tasks.toArray()).toHaveLength(11)
  })

  it('that wait for a handler hold back the next rows', async () => {
    let decide!: () => void
    const { tasks } = await setup(many(100), {
      onInsert: () => new Promise<void>((done) => (decide = done)),
    })
    const live = await newest(tasks)
    const insert = tasks.insert(task(101))
    let moved = false
    const move = Promise.resolve(live.utils.setWindow({ offset: 0, limit: 10 })).then(
      () => (moved = true),
    )
    await new Promise((done) => setTimeout(done, 20))
    // TanStack DB shows what a collection loads after the changes that are being saved.
    expect(moved).toBe(false)
    decide()
    await Promise.all([move, insert.when('settled')])
    expect(live.size).toBe(10)
  })

  it('are saved in the order of their calls', async () => {
    const waits: (() => void)[] = []
    const { db, tasks } = await setup(many(10), {
      onUpdate: ({ transaction }: any) => {
        const { title } = transaction.mutations[0].modified
        if (title === 'refused') throw Error('Not allowed')
        return title === 'slow' ? new Promise<void>((done) => waits.push(done)) : undefined
      },
    })
    await newest(tasks, 10)
    const saved: unknown[] = []
    db.observe(({ changes }) => saved.push(changes[0].value), { detailed: true })
    const slow = tasks.update(9, (draft) => void (draft.title = 'slow')),
      refused = tasks.update(7, (draft) => void (draft.title = 'refused')),
      last = tasks.update(9, (draft) => void (draft.title = 'last'))
    await expect(refused.when('settled')).rejects.toThrow('Not allowed')
    await new Promise((done) => setTimeout(done, 10))
    expect(saved).toEqual([])
    waits[0]()
    await Promise.all([slow.when('settled'), last.when('settled')])
    expect(saved).toMatchObject([{ title: 'slow' }, { title: 'last' }])
    expect((await db.tasks.get(9))!.title).toBe('last')
  })

  it('start before the ones before them have committed', async () => {
    const { db, tasks } = await setup(many(10))
    await newest(tasks, 10)
    const steps: string[] = [],
      native = db.transaction
    transactions(db).mockImplementation(async (...args) => {
      steps.push('start')
      await (native as any).apply(db, args)
      steps.push('commit')
    })
    await Promise.all([11, 13].map((id) => tasks.insert(task(id)).when('settled')))
    expect(steps).toEqual(['start', 'start', 'commit', 'commit'])
  })

  it('of a manual transaction', async () => {
    const { db, tasks } = await setup(many(10))
    await newest(tasks, 10)
    const other = keep(createCollection(quarkStoreCollectionOptions({ table: db.projects })))
    const transaction = createTransaction({
      autoCommit: false,
      mutationFn: ({ transaction }) => tasks.utils.acceptMutations(transaction),
    })
    transaction.mutate(() => {
      tasks.insert(task(11))
      tasks.update(9, (draft) => void (draft.title = 'Changed'))
      other.insert({ id: 'p1', name: 'One' })
    })
    expect(await db.tasks.has(11)).toBe(false)
    await transaction.commit()
    expect(await db.tasks.has(11)).toBe(true)
    expect((await db.tasks.get(9))!.title).toBe('Changed')
    // The other table is not part of what these utils save.
    expect(await db.projects.toArray()).toEqual([])
  })

  it('in several tables are saved together or not at all', async () => {
    const { db, tasks } = await setup(many(10))
    const projects = keep(createCollection(quarkStoreCollectionOptions({ table: db.projects })))
    await newest(tasks, 10)
    const move = (id: number) => {
      const transaction = createTransaction({
        autoCommit: false,
        mutationFn: ({ transaction }) => acceptMutations(transaction),
      })
      transaction.mutate(() => {
        projects.insert({ id: 'p' + id, name: 'New' })
        tasks.insert(task(id, { project: 'p' + id }))
      })
      return transaction
    }
    await move(11).commit()
    expect(await db.projects.get('p11')).toEqual({ id: 'p11', name: 'New' })
    expect(await db.tasks.has(11)).toBe(true)
    // Another tab has added this task.
    await elsewhere(db.name, (store) => store.put(task(12)), false)
    await expect(move(12).commit()).rejects.toMatchObject({ name: 'ConstraintError' })
    expect(await db.projects.has('p12')).toBe(false)
    expect(projects.has('p12')).toBe(false)
  })

  it('in two databases are refused', async () => {
    const [one, two] = [await setup(many(1)), await setup(many(1))]
    const transaction = createTransaction({
      autoCommit: false,
      mutationFn: ({ transaction }) => acceptMutations(transaction),
    })
    transaction.mutate(() => {
      one.tasks.insert(task(5))
      two.tasks.insert(task(5))
    })
    await expect(transaction.commit()).rejects.toThrow(
      /cannot save to both tanstack-\d+ and tanstack-\d+/,
    )
    expect(await one.db.tasks.has(5)).toBe(false)
    // Without a change of any of these tables there is nothing to save.
    const other = keep(createCollection(localOnlyCollectionOptions({ getKey: (row: Task) => row.id })))
    await acceptMutations(other.insert(task(1)))
  })
})

describe('with Sync', () => {
  it('the changes of live queries reach another device', async () => {
    const server = createSyncServer({ file: ':memory:', authorize: (id) => ({ id, role: 'owner' }) })
    cleanups.push(() => server.close())
    const endpoint = await server.listen()
    const device = async () => {
      const { db, tasks } = await setup([])
      const sync = createSync(db, {
        endpoint,
        workspace: 'demo',
        userId: 'alice',
        token: () => 'alice',
        tables: ['tasks'],
        automatic: false,
      })
      cleanups.unshift(() => sync.dispose())
      return { db, tasks, sync, live: await newest(tasks) }
    }
    const [phone, laptop] = [await device(), await device()]
    const { at: _, ...rest } = task(1)
    const row = rest as Task
    await phone.tasks.insert([row, { ...row, id: 3, updated: 3 }]).when('settled')
    expect(await phone.sync.stats()).toMatchObject({ pending: 2 })
    await phone.sync.flush()
    await laptop.sync.flush()
    await vi.waitFor(() => expect(ids(laptop.live)).toEqual([3, 1]))
    // Both edit the same row, in different fields.
    await laptop.tasks.update(1, (draft) => void (draft.title = 'From the laptop')).when('settled')
    await phone.tasks.update(1, (draft) => void (draft.updated = 5)).when('settled')
    for (const { sync } of [laptop, phone, laptop]) await sync.flush()
    for (const { live } of [phone, laptop]) {
      await vi.waitFor(() =>
        expect(live.toArray[0]).toMatchObject({ title: 'From the laptop', updated: 5 }),
      )
      expect(ids(live)).toEqual([1, 3])
    }
  })
})

describe('the collection', () => {
  it('reports a database that does not open', async () => {
    const { db, tasks } = await setup(many(10))
    const failure = vi.spyOn(db, 'metadata').mockRejectedValueOnce(Error('blocked'))
    await expect(tasks.preload()).rejects.toThrow('blocked')
    expect(tasks.status).toBe('error')
    failure.mockRestore()
    await tasks.reload()
    expect(tasks.status).toBe('ready')
    expect(ids(await newest(tasks, 1))).toEqual([9])
  })

  it('shows the same rows during a reload and removes those that are gone', async () => {
    const { db, tasks } = await setup()
    const live = await newest(tasks)
    await elsewhere(db.name, (store) => store.delete(997), false)
    const remove = tasks.delete(999)
    const reload = tasks.reload()
    expect(ids(live)).toEqual([997, 995, 993, 991])
    await Promise.all([reload, remove.when('settled')])
    await vi.waitFor(() => expect(ids(live)).toEqual([995, 993, 991, 989, 987]))
    expect(tasks.has(997)).toBe(false)
  })

  it('stops with its last subscriber and can start again', async () => {
    const { db, tasks } = await setup()
    const live = await newest(tasks)
    await live.cleanup()
    await tasks.cleanup()
    expect(tasks.size).toBe(0)
    await db.tasks.put(task(2001))
    expect(ids(await newest(tasks))).toEqual([2001, 999, 997, 995, 993])
  })

  it('has separate state in each client', async () => {
    const { db } = await setup()
    const options = collectionOptions(
      quarkStoreCollectionOptions({ id: 'tasks', table: db.tasks, nullable: { due: true } }),
    )
    const [one, two] = [new DbClient(), new DbClient()].map((client) =>
      keep(client.collection(options)),
    )
    expect(one).not.toBe(two)
    await newest(one as any)
    expect(one.size).toBe(5)
    expect(two.size).toBe(0)
    await one.insert(task(2001)).when('settled')
    expect(await db.tasks.has(2001)).toBe(true)
    expect(ids(await newest(two as any))[0]).toBe(2001)
  })

  it('takes the options of a collection', async () => {
    const { db } = await setup()
    const tasks = keep(
      createCollection(
        quarkStoreCollectionOptions({
          id: 'my tasks',
          table: db.tasks,
          nullable: { due: false },
          defaultIndexType: BasicIndex,
          gcTime: 10,
        }),
      ),
    )
    expect(tasks.id).toBe('my tasks')
    expect(tasks.config).toMatchObject({
      defaultIndexType: BasicIndex,
      gcTime: 10,
      syncMode: 'on-demand',
    })
  })
})

// These tests call the adapter as TanStack DB does, to control the order of the steps.
describe('a request', () => {
  const field = (name: string) => new IR.PropRef([name]) as any
  const open = () => eq(field('status'), 'open') as any
  const by = (name: string, direction: 'asc' | 'desc' = 'asc', nulls: 'first' | 'last' = 'first') =>
    [{ expression: field(name), compareOptions: { direction, nulls, stringSort: 'lexical' } }] as any
  async function start(rows = many(100), { ready = true, lists = false } = {}) {
    const { db } = await setup(rows)
    const held = new Map<number, Task>(),
      deletes: number[] = [],
      calls: string[] = [],
      receipts: (true | Promise<void>)[] = []
    const options = lists
      ? quarkStoreCollectionOptions({ table: db.lists })
      : quarkStoreCollectionOptions({ table: db.tasks, nullable: { due: true } })
    const begin = () =>
      options.sync.sync({
        collection: { base: held },
        begin: () => {},
        write: ({ type, key, value }: any) => {
          if (type !== 'delete') return held.set(value.id, value)
          deletes.push(key)
          held.delete(key)
        },
        commit: () => receipts.shift() ?? true,
        markReady: () => calls.push('ready'),
        fail: ({ message }: Error) => calls.push('failed: ' + message),
        reportError: ({ message }: Error) => calls.push('error: ' + message),
        reportHealthy: () => calls.push('healthy'),
        invalidateLoadedSubsets: () => calls.push('moved'),
      } as any) as any
    const run = begin()
    cleanups.unshift(() => run.cleanup())
    if (ready) await vi.waitFor(() => expect(calls).toEqual(['ready']))
    const reads = transactions(db)
    const shown = () => [...held.keys()].sort((a, b) => a - b)
    // The next read waits until it is let go.
    const hold = () => {
      let go!: () => void
      const gate = new Promise<void>((done) => (go = done))
      reads.mockImplementationOnce(async (...args) => {
        await gate
        return Object.getPrototypeOf(db).transaction.apply(db, args)
      })
      return go
    }
    return { db, run, begin, held, deletes, shown, calls, receipts, reads, hold }
  }
  it('that ends before its rows arrive leaves nothing', async () => {
    const { run, held } = await start()
    const request = { where: open(), orderBy: by('updated'), limit: 5 }
    const reading = run.loadSubset(request)
    run.unloadSubset(request)
    await reading
    expect(held.size).toBe(0)
  })

  it('that ends with the collection leaves nothing', async () => {
    const { begin, run, held, calls } = await start()
    const reading = run.loadSubset({ where: open() })
    run.cleanup()
    await reading
    expect(held.size).toBe(0)
    // The collection drops its rows itself. After its end nothing may be written.
    const next = begin(),
      request = { where: open() }
    await next.loadSubset(request)
    next.unloadSubset(request)
    next.cleanup()
    await pause()
    expect(held.size).toBe(50)
    expect(calls).toEqual(['ready', 'ready'])
  })

  it('can come twice and end twice', async () => {
    const { run, held, reads } = await start()
    const request = { where: open(), orderBy: by('updated'), limit: 5 },
      other = { ...request, refetch: true }
    await run.loadSubset(request)
    expect(run.loadSubset(request)).toBe(true)
    expect(run.loadSubset(other)).toBe(true)
    run.unloadSubset(request)
    run.unloadSubset(request)
    run.unloadSubset({ ...request })
    await pause()
    expect(held.size).toBe(5)
    expect(reads).toHaveBeenCalledTimes(1)
    run.unloadSubset(other)
    await pause()
    expect(held.size).toBe(0)
  })

  it('that ends removes each of its rows once', async () => {
    const { run, held, deletes } = await start(many(10))
    for (const status of ['open', 'done']) {
      const request = { where: eq(field('status'), status) }
      await run.loadSubset(request)
      run.unloadSubset(request)
      await pause(0)
    }
    expect(held.size).toBe(0)
    expect(deletes).toEqual([1, 3, 5, 7, 9, 0, 2, 4, 6, 8])
  })

  it('keeps the rows that one under way also needs', async () => {
    const { run, deletes, shown, hold } = await start(many(10))
    const request = { where: open() }
    await run.loadSubset(request)
    const go = hold(),
      reading = run.loadSubset({ where: gte(field('updated'), 5) })
    run.unloadSubset(request)
    await pause()
    expect(shown()).toEqual([1, 3, 5, 7, 9])
    go()
    await reading
    expect(shown()).toEqual([5, 6, 7, 8, 9])
    expect(deletes).toEqual([1, 3])
  })

  it('after a restart keeps its rows until it has read, but not a row that has left', async () => {
    const { db, begin, run, shown, hold } = await start(many(10))
    await run.loadSubset({ where: open() })
    run.cleanup()
    const go = hold(),
      next = begin()
    cleanups.unshift(() => next.cleanup())
    const reading = next.loadSubset({ where: open() })
    await pause()
    await elsewhere(db.name, (store) => store.delete(3), false)
    expect(shown()).toEqual([1, 3, 5, 7, 9])
    await db.tasks.update(1, { status: 'done' })
    expect(shown()).toEqual([3, 5, 7, 9])
    go()
    await reading
    expect(shown()).toEqual([5, 7, 9])
  })

  it('that does not come back after a restart loses its rows', async () => {
    const { begin, run, held, deletes, calls } = await start(many(10))
    const restart = () => {
      const next = begin()
      cleanups.unshift(() => next.cleanup())
      return next
    }
    await run.loadSubset({ where: open() })
    run.cleanup()
    // A change that is being saved can still hold these rows back. They show up later.
    held.clear()
    restart().cleanup()
    const next = restart()
    await vi.waitFor(() => expect(calls).toEqual(['ready', 'ready']))
    await pause(0)
    expect(deletes).toEqual([1, 3, 5, 7, 9])
    next.cleanup()
    // A page from a server can bring rows of its own.
    held.set(4, task(4))
    restart()
    await vi.waitFor(() => expect(held.size).toBe(0))
  })

  it('for no rows reads nothing', async () => {
    const { run, reads } = await start()
    expect(run.loadSubset({ orderBy: by('updated'), limit: 0 })).toBe(true)
    expect(run.loadSubset({ where: eq(field('status'), null) })).toBe(true)
    expect(reads).not.toHaveBeenCalled()
  })

  it('after a value that nobody can name gets every match', async () => {
    const { run, held } = await start()
    for (const whereCurrent of [
      and(gte(field('updated'), 5), lt(field('updated'), 9)),
      and(eq(field('updated'), 5), eq(field('title'), 'Task 0005')),
      eq(field('project'), 'p1'),
    ]) {
      const cursor = { whereFrom: gt(field('updated'), 5), whereCurrent }
      const request = { where: open(), orderBy: by('updated'), limit: 2, cursor }
      await run.loadSubset(request)
      expect(held.size).toBe(50)
      run.unloadSubset(request)
      await vi.waitFor(() => expect(held.size).toBe(0))
    }
  })

  it('that is longer than a page reads again, unless nothing follows', async () => {
    const { run, shown, reads } = await start(many(20))
    const page = (limit: number, offset?: number) =>
      run.loadSubset({ where: open(), orderBy: by('updated'), limit, offset })
    await page(3)
    expect(shown()).toEqual([1, 3, 5])
    await page(2, 3)
    expect(shown()).toEqual([1, 3, 5, 7, 9])
    await page(15)
    expect(shown()).toHaveLength(10)
    expect(page(50)).toBe(true)
    expect(reads).toHaveBeenCalledTimes(3)
  })

  it('for one value uses a page only if the page has it', async () => {
    const { run, shown, reads } = await start(many(20))
    const of = (status: string, updated: number) =>
      run.loadSubset({ where: and(eq(field('status'), status), eq(field('updated'), updated)) })
    // Nobody knows yet where this page ends.
    await Promise.all([
      run.loadSubset({ where: open(), orderBy: by('updated'), limit: 3 }),
      of('open', 9),
    ])
    expect(shown()).toEqual([1, 3, 5, 9])
    expect(of('open', 5)).toBe(true)
    expect(reads).toHaveBeenCalledTimes(2)
    await of('open', 7)
    await of('done', 4)
    expect(shown()).toEqual([1, 3, 4, 5, 7, 9])
  })

  it('for a range uses the rows of the same range', async () => {
    const { run, reads } = await start()
    await run.loadSubset({ where: gte(field('updated'), 90) })
    expect(run.loadSubset({ where: gte(field('updated'), 90) })).toBe(true)
    await run.loadSubset({ where: gte(field('updated'), 80) })
    expect(reads).toHaveBeenCalledTimes(2)
  })

  it('in an order that no index has gets and keeps every match', async () => {
    const { db, run, shown } = await start(
      many(6, (id) => ({ title: ['b', 'B', 'a', 'Z', 'ä', 'z'][id] })),
    )
    const [{ expression, compareOptions }] = by('title')
    const orderBy = [{ expression, compareOptions: { ...compareOptions, stringSort: 'locale' } }]
    await run.loadSubset({ orderBy: by('title'), limit: 2 })
    expect(shown()).toEqual([1, 3])
    const request = { orderBy, limit: 2 },
      cursor = { whereFrom: gt(field('title'), 'b'), whereCurrent: eq(field('title'), 'b') }
    await run.loadSubset(request)
    expect(shown()).toEqual([0, 1, 2, 3, 4, 5])
    run.unloadSubset(request)
    await pause(0)
    expect(shown()).toEqual([1, 3])
    await run.loadSubset({ ...request, cursor })
    expect(shown()).toEqual([0, 1, 2, 3, 4, 5])
    await db.tasks.update(5, { title: 'A' })
    expect(shown()).toEqual([0, 1, 2, 3, 4, 5])
  })

  it('can sort and search lists that are indexed as a whole', async () => {
    const { db, run, shown } = await start([], { lists: true })
    await db.lists.bulkPut([
      { id: 1, steps: [2] },
      { id: 2, steps: [1, 3] },
      { id: 3, steps: [] },
    ])
    const request = { where: inArray(3, field('steps')) }
    await run.loadSubset(request)
    expect(shown()).toEqual([2])
    run.unloadSubset(request)
    await run.loadSubset({ orderBy: by('steps'), limit: 1 })
    expect(shown()).toEqual([1, 2, 3])
    await db.lists.put({ id: 1, steps: [1] })
    expect(shown()).toEqual([1, 2, 3])
  })

  it('that does not follow a page of its own query starts with the first row', async () => {
    const { run, shown, reads } = await start(many(40, (id) => (id < 2 ? {} : { due: id })))
    const [one, two] = [{}, {}] as any[],
      rows = (end: number) => Array.from({ length: end + 1 }, (_, id) => id),
      page = (subscription: any, limit: number, value?: number, offset = 0) => ({
        orderBy: by('due'),
        limit,
        offset,
        subscription,
        ...(value && {
          cursor: { whereFrom: gt(field('due'), value), whereCurrent: eq(field('due'), value) },
        }),
      })
    const first = page(one, 3),
      others = [page(two, 12), page(two, 3, 13, 14)]
    for (const request of [first, ...others]) await run.loadSubset(request)
    expect(shown()).toEqual(rows(16))
    // The first query has read up to 4. A row of the other one is taken for its end.
    expect(run.loadSubset({ where: eq(field('due'), 15), subscription: one })).toBe(true)
    expect(run.loadSubset(page(one, 3, 15, 6))).toBe(true)
    // The rows without a value and three pages.
    expect(reads).toHaveBeenCalledTimes(4)
    for (const request of [first, ...others]) run.unloadSubset(request)
    await pause(0)
    expect(shown()).toEqual(rows(16))
    await run.loadSubset(page(one, 3, 30, 17))
    expect(shown()).toEqual(rows(21))
  })

  it('does not count on a page that has failed', async () => {
    const { run, shown, reads } = await start(many(40, () => ({ status: 'open' })))
    const page = { where: open(), orderBy: by('updated'), limit: 3, subscription: {} as any },
      after = (value: number) => ({
        whereFrom: gt(field('updated'), value),
        whereCurrent: eq(field('updated'), value),
      })
    await run.loadSubset(page)
    reads.mockImplementationOnce(() => Promise.reject(Error('busy')))
    await expect(run.loadSubset({ ...page, offset: 3, cursor: after(2) })).rejects.toThrow('busy')
    await run.loadSubset({ ...page, offset: 4, cursor: after(30) })
    expect(shown()).toEqual([0, 1, 2, 3, 4, 5, 6])
  })

  it('after the rows without a value starts with the first value', async () => {
    const { run, shown } = await start(many(40, (id) => (id % 4 ? { due: id } : {})))
    const missing = or(isNull(field('due')), isUndefined(field('due')))
    const cursor = { whereFrom: gt(field('due'), null), whereCurrent: missing }
    await run.loadSubset({ orderBy: by('due'), limit: 3, cursor })
    expect(shown()).toEqual([1, 2, 3])
  })

  it('after the rows without a value ends there if they come last', async () => {
    const { run, shown, reads } = await start(many(40, (id) => (id < 30 ? { due: id } : {})))
    const missing = or(isNull(field('due')), isUndefined(field('due'))),
      page = { orderBy: by('due', 'asc', 'last'), limit: 3, subscription: {} as any },
      next = { ...page, cursor: { whereFrom: gt(field('due'), null), whereCurrent: missing } }
    await run.loadSubset(page)
    await run.loadSubset({ where: eq(field('id'), 35) })
    // Another query holds this row, and it is taken for the end.
    await run.loadSubset({ ...next, offset: 4 })
    expect(shown()).toEqual([0, 1, 2, 3, 4, 5, 6, 35])
    const cursor = { whereFrom: gt(field('due'), 6), whereCurrent: eq(field('due'), 6) }
    await run.loadSubset({ ...page, limit: 50, offset: 7, cursor })
    expect(shown()).toHaveLength(40)
    expect(run.loadSubset({ ...next, limit: 10, offset: 40 })).toBe(true)
    expect(reads).toHaveBeenCalledTimes(4)
  })

  it('for the rows without a value is part of the last page', async () => {
    const { db, run, held, shown, reads } = await start(many(8, (id) => (id % 4 ? { due: id } : {})))
    await run.loadSubset({ orderBy: by('due', 'asc', 'last'), limit: 10 })
    expect(held.size).toBe(8)
    expect(run.loadSubset({ where: or(isNull(field('due')), isUndefined(field('due'))) })).toBe(true)
    await db.tasks.bulkPut([task(8), task(9, { due: null })])
    expect(shown()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    expect(reads).toHaveBeenCalledTimes(1)
  })

  it('with the rows without a value at the end does not count on those of another', async () => {
    const { run, shown } = await start(many(8, (id) => (id % 4 ? { due: id } : {})))
    const first = { orderBy: by('due'), limit: 10 }
    await run.loadSubset(first)
    await run.loadSubset({ orderBy: by('due', 'asc', 'last'), limit: 10 })
    run.unloadSubset(first)
    await pause()
    expect(shown()).toHaveLength(8)
  })

  it('does not trust an index whose other field can be empty', async () => {
    const rows = [
      { id: 1, status: 'a', updated: 1 },
      { id: 2, status: 'b' },
      { id: 3, updated: 2 },
      { id: 4, status: 'a', updated: 3 },
    ]
    const db = database('tanstack-' + ++names, {
      version: 1,
      tables: {
        items: table<{ id: number; status?: string; updated?: number }>()
          .primaryKey('id')
          .index(['updated', 'status']),
      },
    })
    cleanups.push(() => db.close())
    await db.items.bulkPut(rows)
    const items = (nullable: { status: boolean; updated: boolean }) =>
      keep(createCollection(quarkStoreCollectionOptions({ table: db.items, nullable })))
    const last = (source: any) =>
      watch((q: any) =>
        q
          .from({ t: source })
          .where(({ t }: any) => gte(t.updated, 2))
          .orderBy(({ t }: any) => t.updated)
          .limit(1),
      )
    expect(ids(await last(items({ status: true, updated: false })))).toEqual([3])
    // The app has said that every row has a status.
    expect(ids(await last(items({ status: false, updated: false })))).toEqual([4])
  })

  it('can have conditions that no index answers', async () => {
    const { run, shown } = await start(many(12, (id) => (id % 4 ? {} : { tags: ['a'], pinned: true })))
    const of = async (where: any) => {
      const request = { where }
      await run.loadSubset(request)
      const found = shown()
      run.unloadSubset(request)
      await pause(0)
      expect(shown()).toEqual([])
      return found
    }
    expect(await of(field('pinned'))).toEqual([0, 4, 8])
    expect(await of(eq(field('at'), new Date(Number.NaN)))).toEqual([])
    expect(await of(eq(field('project'), { name: 'p1' }))).toEqual([])
    expect(await of(inArray(null, field('tags')))).toEqual([])
    expect(await of(eq(field('tags'), 'a'))).toEqual([])
    expect(await of(inArray(field('id'), 'a list' as any))).toEqual([])
    expect(await of(inArray(field('id'), [Number.NaN, 3]))).toEqual([3])
    expect(await of(and(eq(field('id'), 3), eq(field('id'), 4)))).toEqual([])
    expect(await of(and(inArray(field('id'), [1, 2, 3]), inArray(field('id'), [2, 3, 4])))).toEqual([
      2, 3,
    ])
    expect(await of(and(inArray('a', field('tags')), inArray('b', field('tags'))))).toEqual([])
    // The collection knows this one. The table has to give all rows.
    expect(await of(eq(field('$hasPendingWrites'), true))).toHaveLength(12)
  })

  it('for one date follows its rows', async () => {
    const { db, run, shown, reads } = await start(many(9, (id) => ({ at: new Date(id % 3) })))
    await run.loadSubset({ where: and(gte(field('at'), new Date(1)), lt(field('at'), new Date(2))) })
    expect(shown()).toEqual([1, 4, 7])
    await db.tasks.update(1, { at: new Date(2) })
    await db.tasks.update(2, { at: new Date(1) })
    expect(shown()).toEqual([2, 4, 7])
    expect(run.loadSubset({ where: eq(field('at'), new Date(1)) })).toBe(true)
    expect(reads).toHaveBeenCalledTimes(1)
  })

  it('reads again what changed while it was reading', async () => {
    const { db, run, reads } = await start()
    const reading = run.loadSubset({ where: open() })
    db.refresh('tasks')
    await reading
    await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2))
    await pause()
    expect(reads).toHaveBeenCalledTimes(2)
  })

  it('reads once for several messages, and once more for those in between', async () => {
    const { db, run, reads } = await start()
    await run.loadSubset({ where: open() })
    db.refresh('tasks')
    db.refresh()
    db.refresh('projects')
    reads.mockImplementationOnce((...args) => {
      const reading = Object.getPrototypeOf(db).transaction.apply(db, args)
      db.refresh('tasks')
      db.refresh('tasks')
      return reading
    })
    await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(3))
    await pause()
    expect(reads).toHaveBeenCalledTimes(3)
  })

  it('is read by one transaction at a time, with a pause for writers', async () => {
    const { db, run, reads, hold } = await start()
    await run.loadSubset({ where: open() })
    const go = hold()
    db.refresh('tasks')
    await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2))
    db.refresh('tasks')
    await pause(30)
    expect(reads).toHaveBeenCalledTimes(2)
    const timers = vi.spyOn(globalThis, 'setTimeout')
    go()
    await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(3))
    // The pause is as long as the last read.
    expect(timers.mock.calls.find(([{ name }]) => name === 'refresh')![1]).toBeGreaterThan(20)
  })

  it('pauses for a second at most, also if the browser has suspended the page while it read', async () => {
    const { db, run, reads, hold } = await start()
    await run.loadSubset({ where: open() })
    const go = hold()
    db.refresh('tasks')
    await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2))
    db.refresh('tasks')
    const now = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => now() + 600_000)
    const timers = vi.spyOn(globalThis, 'setTimeout')
    go()
    const wait = await vi.waitFor(() => {
      const timer = timers.mock.calls.find(([{ name }]) => name === 'refresh')
      expect(timer).toBeDefined()
      return timer![1]
    })
    expect(wait).toBeGreaterThan(900)
    expect(wait).toBeLessThanOrEqual(1000)
  })

  it('that has ended is not read again', async () => {
    const { db, run, reads } = await start()
    const request = { where: open() }
    await run.loadSubset(request)
    db.refresh('tasks')
    run.unloadSubset(request)
    await pause()
    expect(reads).toHaveBeenCalledTimes(1)
    await run.loadSubset(request)
    db.refresh('tasks')
    db.refresh('tasks')
    run.cleanup()
    await pause()
    expect(reads).toHaveBeenCalledTimes(2)
  })

  it('can come before the collection is ready', async () => {
    const { db, begin, held, shown, calls, reads } = await start(many(10))
    let opened!: (revision: number) => void
    vi.spyOn(db, 'metadata').mockReturnValueOnce(new Promise<any>((done) => (opened = done)))
    const run = begin()
    cleanups.unshift(() => run.cleanup())
    await run.loadSubset({ where: open() })
    expect(shown()).toEqual([1, 3, 5, 7, 9])
    held.clear()
    db.refresh('tasks')
    await pause()
    expect(reads).toHaveBeenCalledTimes(1)
    opened(1)
    await vi.waitFor(() => expect(shown()).toEqual([1, 3, 5, 7, 9]))
    expect(calls).toEqual(['ready', 'ready'])
  })

  it('takes rows only from the table, and nothing from a message that is older than them', async () => {
    const { db, run, reads, shown } = await start(many(10))
    await run.loadSubset({ where: open() })
    const channel = new BroadcastChannel('quark:' + db.name),
      say = (revision: number) =>
        channel.postMessage({
          sender: 'other',
          revision,
          external: true,
          changes: [{ table: 'tasks', key: 1 }],
        })
    say(1)
    await pause()
    expect(reads).toHaveBeenCalledTimes(1)
    say(2)
    await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2))
    await pause()
    channel.close()
    expect(shown()).toEqual([1, 3, 5, 7, 9])
  })

  it('keeps a page complete while earlier changes wait for the screen', async () => {
    const { db, run, shown, receipts } = await start(many(100, () => ({ status: 'open' })))
    await run.loadSubset({ where: open(), orderBy: by('updated'), limit: 3 })
    expect(shown()).toEqual([0, 1, 2])
    // An optimistic change of the app holds the rows of both reads.
    const show: (() => void)[] = [],
      later = () => new Promise<void>((done) => show.push(done))
    receipts.push(true, later(), true, later())
    await db.tasks.delete(0)
    await vi.waitFor(() => expect(shown()).toEqual([1, 2, 3]))
    await db.tasks.delete(1)
    await vi.waitFor(() => expect(shown()).toEqual([2, 3, 4]))
    show[0]()
    await pause(0)
    const waiting = run.loadSubset({ where: open(), orderBy: by('updated'), limit: 3 })
    expect(waiting).toBeInstanceOf(Promise)
    show[1]()
    await waiting
    await db.tasks.delete(2)
    await vi.waitFor(() => expect(shown()).toEqual([3, 4, 5]))
  })

  it('for a page reads no more than it takes to complete it', async () => {
    const { db, run, shown, reads, hold } = await start(many(10))
    await run.loadSubset({ where: open(), orderBy: by('updated'), limit: 3 })
    const go = hold()
    db.refresh('tasks')
    await vi.waitFor(() => expect(reads).toHaveBeenCalledTimes(2))
    // The read that is under way also completes the page.
    await db.tasks.delete(1)
    await pause()
    expect(reads).toHaveBeenCalledTimes(2)
    go()
    await vi.waitFor(() => expect(shown()).toEqual([3, 5, 7]))
    // Nothing can take the place of these rows.
    await db.tasks.bulkDelete([7, 9])
    await vi.waitFor(() => expect(shown()).toEqual([3, 5]))
    await pause()
    const before = reads.mock.calls.length
    await db.tasks.delete(3)
    await pause()
    expect(shown()).toEqual([5])
    expect(reads).toHaveBeenCalledTimes(before)
  })

  it('says when the pages after it have moved', async () => {
    const { db, run, shown, calls } = await start(many(100, () => ({ status: 'open' })))
    await run.loadSubset({ where: open(), orderBy: by('updated'), limit: 3 })
    await elsewhere(db.name, (store) => {
      for (let id = 200; id < 210; id++) store.put(task(id, { status: 'open', updated: -id }))
    })
    // The page ends where it did before, so the next one still follows it.
    await vi.waitFor(() => expect(shown()).toHaveLength(13))
    expect(calls).toEqual(['ready'])
    await elsewhere(db.name, (store) => {
      for (let id = 210; id < 500; id++) store.put(task(id, { status: 'open', updated: -id }))
    })
    // It would be too long now.
    await vi.waitFor(() => expect(shown()).toEqual([497, 498, 499]))
    expect(calls).toEqual(['ready', 'moved'])
  })

  it('reports a page that cannot be completed, and tries again', async () => {
    const { db, run, shown, calls, reads } = await start(many(100, () => ({ status: 'open' })))
    await run.loadSubset({ where: open(), orderBy: by('updated'), limit: 3 })
    reads.mockRejectedValueOnce(Error('disk'))
    await db.tasks.delete(0)
    await vi.waitFor(() => expect(calls).toEqual(['ready', 'error: disk']))
    expect(shown()).toEqual([1, 2])
    await db.projects.put({ id: 'p1', name: 'One' })
    await vi.waitFor(() => expect(shown()).toEqual([1, 2, 3]))
    expect(calls).toEqual(['ready', 'error: disk', 'healthy'])
  })

  it('that succeeds lets one that has failed try again', async () => {
    const { db, run, shown, calls, reads } = await start(many(10))
    await run.loadSubset({ where: eq(field('id'), 1) })
    reads.mockRejectedValueOnce(Error('disk'))
    await elsewhere(db.name, (store) => store.delete(1))
    await vi.waitFor(() => expect(calls).toEqual(['ready', 'error: disk']))
    await run.loadSubset({ where: eq(field('id'), 2) })
    expect(shown()).toEqual([1, 2])
    expect(calls).toEqual(['ready', 'error: disk'])
    await vi.waitFor(() => expect(shown()).toEqual([2]))
    expect(calls).toEqual(['ready', 'error: disk', 'healthy'])
  })

  it('leaves no timer or listener behind', async () => {
    const { db, begin } = await start()
    const added: unknown[][] = [],
      removed: unknown[][] = [],
      add = (...args: unknown[]) => void added.push(args),
      remove = (...args: unknown[]) => void removed.push(args)
    vi.stubGlobal('document', { addEventListener: add, removeEventListener: remove })
    vi.stubGlobal('addEventListener', add)
    vi.stubGlobal('removeEventListener', remove)
    try {
      const stop = vi.fn(),
        timers = vi.spyOn(globalThis, 'setInterval'),
        cleared = vi.spyOn(globalThis, 'clearInterval')
      vi.spyOn(db, 'observe').mockReturnValueOnce(stop)
      begin().cleanup()
      expect(stop).toHaveBeenCalledTimes(1)
      expect(cleared).toHaveBeenCalledWith(timers.mock.results[0].value)
      expect(added.map(([name]) => name)).toEqual(['online', 'visibilitychange'])
      expect(removed).toEqual(added)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('finds the changes of other tabs without BroadcastChannel', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    vi.stubGlobal('BroadcastChannel', undefined)
    try {
      const { db, run, shown, calls } = await start(many(10))
      await run.loadSubset({ where: open() })
      await elsewhere(db.name, (store) => store.delete(3), false)
      await pause()
      expect(shown()).toEqual([1, 3, 5, 7, 9])
      vi.advanceTimersByTime(1000)
      await vi.waitFor(() => expect(shown()).toEqual([1, 5, 7, 9]))
      vi.spyOn(db, 'metadata').mockRejectedValueOnce(Error('disk'))
      vi.advanceTimersByTime(1000)
      await vi.waitFor(() => expect(calls).toEqual(['ready', 'error: disk']))
      vi.advanceTimersByTime(1000)
      await vi.waitFor(() => expect(calls).toEqual(['ready', 'error: disk', 'healthy']))
      run.cleanup()
      vi.advanceTimersByTime(1000)
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('can fail or stop at the start', async () => {
    const { db, begin, calls } = await start()
    const failure = vi.spyOn(db, 'metadata')
    begin().cleanup()
    failure.mockRejectedValueOnce(Error('blocked'))
    begin().cleanup()
    await pause()
    expect(calls).toEqual(['ready'])
    failure.mockRejectedValueOnce(Error('blocked'))
    begin()
    await vi.waitFor(() => expect(calls).toEqual(['ready', 'failed: blocked']))
  })
})

it('has types for the row, the key and the nullable fields', async () => {
  const { db } = await setup([])
  const tasks = createCollection(
    quarkStoreCollectionOptions({ table: db.tasks, nullable: { due: true } }),
  )
  const key: number | undefined = tasks.toArray[0]?.$key
  expect(key).toBeUndefined()
  // @ts-expect-error A row can have no `due`, so its index does not have all rows.
  void quarkStoreCollectionOptions({ table: db.tasks })
  // @ts-expect-error `title` always has a value.
  void quarkStoreCollectionOptions({ table: db.tasks, nullable: { due: true, title: true } })
  void quarkStoreCollectionOptions({ table: db.projects })
  // @ts-expect-error The key comes from the table.
  void quarkStoreCollectionOptions({ table: db.projects, getKey: (row) => row.id })
  // @ts-expect-error A wrong field.
  const wrong = () => tasks.update(1, (draft) => void (draft.titel = ''))
  expect(wrong).toBeTypeOf('function')
  const dates = database('tanstack-types', {
    version: 1,
    tables: { days: table<{ day: Date; note: string }>().primaryKey('day') },
  })
  // @ts-expect-error A date cannot be the key of a collection.
  void quarkStoreCollectionOptions({ table: dates.days })
  dates.close()
})
