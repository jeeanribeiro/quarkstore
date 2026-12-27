import {
  and,
  createCollection,
  createLiveQueryCollection,
  createTransaction,
  eq,
  gt,
  gte,
  inArray,
  isNull,
  like,
  localOnlyCollectionOptions,
  lt,
  lte,
  not,
  or,
  type Collection,
} from '@tanstack/db'
import { database, table } from '@quarkstore/db'
import { quarkStoreCollectionOptions } from '@quarkstore/tanstack-db'

// Random changes under random live queries. Whenever the changes have settled, each query has to
// show what a plain filter and sort of the whole table give. Vitest and the browsers both run this.
type Task = {
  id: number
  status: 'open' | 'done' | 'blocked'
  rank: number
  title: string
  due?: number | null
  at: Date
  tags?: string[]
  pinned: boolean
}
type Tasks = Collection<Task, number, any, any, any>
const make = (name: string) =>
  database(name, {
    version: 1,
    tables: {
      tasks: table<Task>()
        .primaryKey('id')
        .index(['status', 'rank'])
        .index('rank')
        .index('due')
        .index(['status', 'due'])
        .index('at')
        .index('title')
        .index('tags', { multi: true }),
    },
  })

const random = (seed: number) => {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
  const int = (n: number) => Math.floor(next() * n)
  return { int, pick: <T>(from: readonly T[]) => from[int(from.length)] }
}
type Random = ReturnType<typeof random>
const size = 120
const sample = ({ int, pick }: Random, id = int(size)): Task => {
  const due = pick([undefined, null, int(9), int(9), int(9)]),
    tags = pick([undefined, [], ['a'], ['b'], ['a', 'b']])
  return {
    id,
    status: pick(['open', 'open', 'done', 'blocked']),
    rank: int(30),
    title: pick(['ab', 'aB', 'b', 'Ba', 'ä', 'abc', '']) + int(4),
    ...(due === undefined ? {} : { due }),
    ...(tags && { tags }),
    at: new Date(int(20)),
    pinned: !int(3),
  }
}

type Window = { offset: number; limit?: number }
function query({ int, pick }: Random) {
  const n = int(30),
    status = pick(['open', 'done', 'blocked'] as const),
    due = int(9)
  // The filter for TanStack DB and what it means for a row.
  const [filter, accepts] = pick<[((t: any) => any) | undefined, (t: Task) => boolean]>([
    [undefined, () => true],
    [undefined, () => true],
    [(t) => eq(t.status, status), (t) => t.status === status],
    [(t) => eq(t.status, status), (t) => t.status === status],
    [(t) => and(eq(t.status, status), gt(t.rank, n)), (t) => t.status === status && t.rank > n],
    [(t) => and(gte(t.rank, n), lt(t.rank, n + 9)), (t) => t.rank >= n && t.rank < n + 9],
    [(t) => lte(t.due, due), (t) => t.due != null && t.due <= due],
    [(t) => and(eq(t.status, status), eq(t.due, due)), (t) => t.status === status && t.due === due],
    [(t) => inArray(t.status, ['open', 'blocked']), (t) => t.status !== 'done'],
    [
      (t) => inArray(t.id, [n, n + 1, n + 40, n + 80]),
      (t) => [n, n + 1, n + 40, n + 80].includes(t.id),
    ],
    [(t) => inArray('a', t.tags), (t) => !!t.tags?.includes('a')],
    [(t) => eq(t.pinned, true), (t) => t.pinned],
    [(t) => or(eq(t.status, status), eq(t.pinned, true)), (t) => t.status === status || t.pinned],
    [(t) => not(eq(t.status, status)), (t) => t.status !== status],
    [(t) => isNull(t.due), (t) => t.due === null],
    [(t) => like(t.title, 'a%'), (t) => t.title.startsWith('a')],
    [(t) => gte(t.at, new Date(n)), (t) => +t.at >= n],
    [(t) => eq(t.at, new Date(n % 20)), (t) => +t.at === n % 20],
    [(t) => eq(t.id, n), (t) => t.id === n],
  ])
  const field = pick(['rank', 'rank', 'due', 'due', 'at', 'title', 'id', 'pinned', undefined] as const),
    order = {
      direction: pick(['asc', 'desc'] as const),
      nulls: pick(['first', 'last'] as const),
      ...(int(6) ? {} : { stringSort: 'locale' as const, locale: 'en' }),
    },
    second = pick(['id', 'rank', undefined] as const),
    limit = field && int(4) ? 1 + int(12) : undefined,
    offset = limit && !int(4) ? int(6) : 0
  const compare = (a: any, b: any) => {
    if (a == null || b == null)
      return a == null && b == null ? 0 : (a == null) === (order.nulls === 'first') ? -1 : 1
    const by =
      typeof a === 'string' && 'locale' in order ? a.localeCompare(b, 'en') : +(a > b) - +(a < b)
    return order.direction === 'desc' ? -by : by
  }
  return {
    limit,
    text: JSON.stringify({
      filter: String(filter),
      n,
      status,
      due,
      field,
      order,
      second,
      limit,
      offset,
    }),
    // Rows that tie are in the order of their keys.
    expected: (rows: Task[], { offset: from, limit: count }: Window) =>
      rows
        .filter(accepts)
        .sort(
          (a, b) =>
            (field && compare(a[field], b[field])) ||
            (field && second && a[second] - b[second]) ||
            a.id - b.id,
        )
        .slice(from, count && from + count),
    open: (tasks: Tasks) => {
      const live = createLiveQueryCollection((q) => {
        let result: any = q.from({ t: tasks })
        if (filter) result = result.where(({ t }: any) => filter(t))
        if (field) result = result.orderBy(({ t }: any) => t[field], order)
        if (field && second) result = result.orderBy(({ t }: any) => t[second])
        if (limit) result = result.limit(limit)
        if (offset) result = result.offset(offset)
        return result
      }) as any
      // A live query reads nothing until somebody subscribes to it.
      live.subscribeChanges(() => {}, { includeInitialState: true })
      return live
    },
  }
}
const content = (rows: any[]) =>
  JSON.stringify(
    rows.map(({ id, status, rank, title, due, at, tags, pinned }) => [
      id,
      status,
      rank,
      title,
      due === undefined ? 'none' : due,
      +at,
      tags ?? 'none',
      pinned,
    ]),
  )
const ids = (rows: { id: number }[]) => rows.map(({ id }) => id).join()
const wait = (ms = 0) => new Promise((done) => setTimeout(done, ms))

/** Returns how many rows the queries have shown. Throws with the last steps if one of them is wrong. */
export async function simulate(seed: number, steps: number) {
  const r = random(seed),
    { int, pick } = r,
    name = 'tanstack-model-' + seed + '-' + Date.now(),
    log: string[] = []
  const db = make(name)
  await db.tasks.bulkPut(
    Array.from({ length: size }, (_, id) => id)
      .filter(() => int(4))
      .map((id) => sample(r, id)),
  )
  // Some writes wait for the app first, and some are refused.
  const decide = async () => {
    const delay = pick([0, 0, 0, 1, 5]),
      refused = !int(8)
    if (delay) await wait(delay)
    if (refused) throw Error('refused')
  }
  const tasks = createCollection(
    quarkStoreCollectionOptions({
      table: db.tasks,
      nullable: { due: true },
      onInsert: decide,
      onUpdate: decide,
      onDelete: decide,
    }),
  ) as unknown as Tasks

  // Another tab writes without any notice in this one. Its message names the table alone.
  const other = await new Promise<IDBDatabase>((done) => {
    const request = indexedDB.open(name)
    request.onsuccess = () => done(request.result)
  })
  const channel = new BroadcastChannel('quark:' + name)
  const elsewhere = (work: (store: IDBObjectStore) => void) =>
    new Promise<void>((done, fail) => {
      const tx = other.transaction(['tasks', '$quark'], 'readwrite'),
        meta = tx.objectStore('$quark')
      let revision = 0
      work(tx.objectStore('tasks'))
      meta.get('revision').onsuccess = (event) => {
        revision = ((event.target as IDBRequest).result ?? 0) + 1
        meta.put(revision, 'revision')
      }
      tx.onabort = () => fail(tx.error)
      tx.oncomplete = () => {
        channel.postMessage({
          sender: 'other',
          revision,
          external: true,
          changes: [{ table: 'tasks' }],
        })
        done()
      }
    })

  let queries: (ReturnType<typeof query> & { live: any })[] = []
  // A reload ends a move of the window that has not finished.
  const windowOf = ({ live, limit }: { live: any; limit?: number }): Window =>
    limit ? live.utils.getWindow() : { offset: 0 }
  const add = () => {
    const next = query(r)
    log.push('query ' + next.text)
    queries.push({ ...next, live: next.open(tasks) })
  }
  // A write of the same moment can delete the row first, or take the key of a new one.
  const settled = (transaction: { when: (state: 'settled') => Promise<unknown> }) =>
    transaction.when('settled').catch((error?: Error) => {
      // A failed write also takes back the later ones of the same row, without an error of their own.
      if (error && !/no longer exists|refused/.test(error.message) && error.name !== 'ConstraintError')
        throw error
      log.push('taken back: ' + error?.message)
    })
  const change = (held: number[], row: Task) => {
    const { id: _, ...patch } = row,
      id = held.length ? pick(held) : undefined,
      kind = int(5)
    if (id === undefined || kind === 0) {
      if (tasks.has(row.id)) return
      log.push('insert ' + JSON.stringify(row))
      return tasks.insert(row)
    }
    if (kind === 1) {
      log.push('delete ' + id)
      return tasks.delete(id)
    }
    log.push('update ' + id + ' ' + JSON.stringify(patch))
    return tasks.update(id, (draft: any) => {
      if (int(2)) Object.assign(draft, patch)
      else draft.rank = patch.rank
      if (!('due' in patch) && int(2)) delete draft.due
    })
  }
  const step = async () => {
    const kind = int(18),
      held = [...tasks.keys()],
      row = sample(r)
    if (kind < 5) {
      const transaction = change(held, row)
      return transaction && settled(transaction)
    }
    if (kind === 5) {
      const transaction = createTransaction({
        autoCommit: false,
        mutationFn: ({ transaction }) => tasks.utils.acceptMutations(transaction),
      })
      const again = () => {
        if (transaction.state !== 'pending') return
        try {
          transaction.mutate(() => void change([...tasks.keys()], sample(r)))
        } catch (error) {
          // Another tab deleted the row that this transaction has updated.
          if (!/mutation combination/.test((error as Error).message)) throw error
          transaction.rollback()
        }
      }
      for (let left = 1 + int(4); left--;) again()
      if (int(2)) await wait(int(3))
      if (int(3)) again()
      log.push('transaction of ' + transaction.mutations.length)
      if (transaction.state !== 'pending') return
      if (!int(4)) {
        transaction.rollback()
        return
      }
      void transaction.commit().catch(() => {})
      return settled(transaction)
    }
    if (kind === 6) {
      log.push('put ' + JSON.stringify(row))
      return db.tasks.put(row)
    }
    if (kind === 7) {
      log.push('table delete ' + row.id)
      return db.tasks.delete(row.id)
    }
    if (kind === 8) {
      const rows = Array.from({ length: pick([3, 20, 70]) }, () => sample(r))
      log.push('bulk ' + rows.length)
      return db.tasks.bulkPut(rows)
    }
    if (kind < 12) {
      const rows = Array.from({ length: pick([1, 3, 30]) }, () => sample(r)),
        gone = Array.from({ length: pick([0, 2, 30]) }, () => int(size))
      log.push('elsewhere ' + JSON.stringify(rows) + ' without ' + gone)
      return elsewhere((store) => {
        for (const value of rows) store.put(value)
        for (const id of gone) store.delete(id)
      })
    }
    if (kind === 12) return add()
    if (kind === 13 && queries.length > 1) {
      const [old] = queries.splice(int(queries.length), 1)
      log.push('close ' + old.text)
      return old.live.cleanup()
    }
    if (kind === 14 && !int(3)) {
      log.push('reload')
      // A restart ends a reload.
      return tasks.reload().catch((error) => {
        if (error.name !== 'AbortError') throw error
      })
    }
    if (kind === 15 && !int(3)) {
      log.push('restart')
      const old = queries
      queries = []
      await Promise.all(old.map(({ live }) => live.cleanup()))
      // Another step may have opened a query meanwhile.
      if (!queries.length) await tasks.cleanup()
      return add()
    }
    const target = pick(queries.filter(({ limit }) => limit))
    if (!target) return
    const window = { offset: int(3) ? 0 : int(8), limit: 1 + int(40) }
    log.push('window ' + JSON.stringify(window) + ' ' + target.text)
    void Promise.resolve(target.live.utils.setWindow(window)).catch(() => {})
  }

  let shown = 0
  add()
  try {
    let running: unknown[] = []
    for (let i = 0; i < steps; i++) {
      // Some steps do not wait for the ones before them.
      const burst = Array.from({ length: pick([1, 1, 2, 5]) }, () => step())
      running.push(...burst)
      if (int(3)) await Promise.all(burst)
      else await Promise.race(burst)
      if (!int(3)) await wait()
      if (int(3) && i < steps - 1) continue
      await Promise.all(running)
      running = []
      const rows = await db.tasks.toArray(),
        start = performance.now()
      for (;;) {
        await wait()
        const wrong = queries.find(
          (entry) => content(entry.live.toArray) !== content(entry.expected(rows, windowOf(entry))),
        )
        if (!wrong) break
        if (performance.now() - start < 5000) continue
        const { live, expected, text, open } = wrong,
          window = windowOf(wrong)
        // The same query over all rows in memory tells a mistake here from one of TanStack DB.
        const memory = open(
          createCollection(
            localOnlyCollectionOptions<Task, number>({
              getKey: (row) => row.id,
              initialData: rows,
              autoIndex: 'eager',
              defaultIndexType: tasks.config.defaultIndexType,
              defaultStringCollation: tasks.config.defaultStringCollation,
            }),
          ) as unknown as Tasks,
        )
        if (window.limit) await memory.utils.setWindow(window)
        const right = expected(rows, window),
          show = ids(live.toArray) === ids(right) ? content : ids
        throw Error(
          `Seed ${seed}, step ${i}: ${text} ${JSON.stringify(window)}\n` +
            `shows ${show(live.toArray)}\ninstead of ${show(right)}\nand in memory ${show(memory.toArray)}\n` +
            `Status ${live.status}, loading ${live.isLoadingSubset}, ${tasks.size} of ${rows.length} rows held.\n` +
            log.slice(-12).join('\n'),
        )
      }
      for (const { live } of queries) shown += live.size
    }
    return shown
  } finally {
    await Promise.all(queries.map(({ live }) => live.cleanup()))
    await tasks.cleanup()
    channel.close()
    other.close()
    db.close()
    indexedDB.deleteDatabase(name)
  }
}
