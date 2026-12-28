import type { LoadSubsetOptions, SyncConfig, SyncConfigRes } from '@tanstack/db'
import type { Commit } from '@quarkstore/db'
import {
  after,
  comparable,
  conditions,
  everything,
  implies,
  lacking,
  narrow,
  ordering,
  position,
  search,
  upTo,
  type Condition,
  type Nullable,
  type Order,
  type Range,
  type Row,
  type Table,
  type Value,
} from './request.js'

export type Key = string | number
type Sync = Parameters<SyncConfig<Row, Key>['sync']>[0]
/** The rows that follow `from` in this order, through all that have the value `to`. */
type Page = Order & {
  size: number
  from?: Value
  /** Not set if no row follows. */
  to?: Value
  /** How far the page may grow before it is cut to its size again. */
  most: number
  /** Whether the order of the request is the order of the index, also for text. */
  lexical: boolean
  /** The rows without a value come last. */
  last?: Condition
}
/** What a request has read. Later changes keep it up to date for as long as a request uses it. */
type Source = {
  wanted: Condition[]
  /** Not set if the source holds all rows that meet the conditions. */
  page?: Page
  keys: Set<Key>
  users: number
  loaded?: boolean
  /** A read is under way. It includes every change that is announced before it ends. */
  reading?: boolean
  /** The table changed, and nobody said which rows. */
  stale?: boolean
  /** Settles when the source holds what was asked of it. */
  pending?: Promise<void>
}
type Found = { rows: Row[]; to?: Value; most?: number; all?: boolean }

const before = (a: Value, b: Value, { desc }: Order) =>
  (desc ? indexedDB.cmp(b, a) : indexedDB.cmp(a, b)) < 0
const inside = (page: Page, value: unknown) =>
  comparable(value)
    ? (page.from === undefined || before(page.from, value, page)) &&
      (page.to === undefined || !before(page.to, value, page))
    : !!page.last && page.to === undefined

async function read(table: Table, { wanted, page }: Source, nullable: Nullable): Promise<Found> {
  const all = async (list = wanted): Promise<Row[]> => everything(table, list, nullable).toArray()
  if (!page) return { rows: await all() }
  const { field, desc, size, from, to, most, last } = page
  const find = (within?: Range) => search(table, wanted, page, within)!.query
  const start = from === undefined ? undefined : after(from, desc)
  if (to !== undefined) {
    // Read up to the same value again. The next page starts there.
    const rows = await find(narrow(start, upTo(to, desc)))
      .limit(most + 1)
      .toArray()
    if (rows.length >= size && rows.length <= most) return { rows, to, most }
  }
  let rows: Row[] = await find(start)
    .limit(size + 1)
    .toArray()
  // The index has these values in another order than the request.
  if (
    rows.some(
      ({ [field]: value }) => !comparable(value) || (!page.lexical && typeof value === 'string'),
    )
  )
    return { rows: await all(), all: true }
  const end = rows[size - 1]?.[field],
    next = rows[size]
  if (!next) {
    if (last) rows = rows.concat(await all([...wanted, last]))
    return { rows, most: rows.length + size + 200 }
  }
  rows.pop()
  // More rows can have the last value. A page ends with all of them.
  if (!indexedDB.cmp(next[field], end))
    rows = rows.concat(await find({ low: end, high: end }).toArray())
  return { rows, to: end, most: rows.length + size + 200 }
}

/**
 * Reads what live queries ask for and applies every later change of these rows. `loose` holds the
 * keys of written rows that may have no source. A reload keeps the rows of the run before it, so
 * each run passes the set on to the next.
 */
export function follow(table: Table, nullable: Nullable, loose: Set<Key>, sync: Sync): SyncConfigRes {
  const { db, name } = table,
    { key } = table.definition
  const sources = new Set<Source>(),
    demands = new Map<LoadSubsetOptions, Source[]>()
  for (const id of sync.collection.base.keys()) loose.add(id)
  let revision: number | undefined,
    ready = false,
    closed = false,
    failed = false,
    refreshing = false,
    rest = 0,
    timer: ReturnType<typeof setTimeout> | undefined

  function some(test: (source: Source) => unknown) {
    for (const source of sources) if (test(source)) return source
  }
  const outdated = ({ loaded, stale }: Source) => loaded && stale
  function report(error?: unknown) {
    if (closed || !ready || (!error && !failed)) return
    failed = !!error
    if (error) sync.reportError(error)
    else sync.reportHealthy()
  }
  // Remove the rows without a source. A read that is under way may bring some of them back.
  function sweep() {
    if (some(({ loaded }) => !loaded)) return
    for (const id of loose)
      if (!some(({ keys }) => keys.has(id))) sync.write({ type: 'delete', key: id })
    loose.clear()
  }
  function sweepSoon() {
    queueMicrotask(() => {
      if (closed || !loose.size) return
      sync.begin()
      sweep()
      sync.commit()
    })
  }
  function drop(source: Source) {
    sources.delete(source)
    for (const id of source.keys) loose.add(id)
  }

  // Reads these sources in one snapshot and applies them together. IndexedDB delivers the result
  // before the next change of the table can commit, so no change is applied out of order.
  async function load(list: Source[]) {
    for (const source of list) {
      source.stale = false
      source.reading = true
    }
    let found: Found[]
    try {
      found = await db.transaction(
        [name],
        (tx) => Promise.all(list.map((source) => read(tx[name] as Table, source, nullable))),
        { mode: 'readonly' },
      )
    } catch (error) {
      for (const source of list)
        if (source.loaded) source.stale = true
        else drop(source)
      sweepSoon()
      throw error
    } finally {
      for (const source of list) source.reading = false
    }
    if (closed) return { applied: true as const }
    let shorter = false
    sync.begin()
    list.forEach((source, i) => {
      // Nobody has waited for it.
      if (!sources.has(source)) return
      const { rows, to, most, all } = found[i],
        { page, keys } = source
      if (all) source.page = undefined
      else if (page) {
        if (source.loaded && to !== undefined && (page.to === undefined || before(to, page.to, page)))
          shorter = true
        page.to = to
        page.most = most!
      }
      source.loaded = true
      source.keys = new Set()
      for (const row of rows) {
        source.keys.add(row[key])
        sync.write({ type: 'update', value: row })
      }
      for (const id of keys) if (!source.keys.has(id)) loose.add(id)
    })
    sweep()
    const applied = sync.commit()
    // The page that follows a shorter one no longer starts at its end.
    if (shorter)
      void Promise.resolve(applied).then(
        () => sync.invalidateLoadedSubsets(),
        () => {},
      )
    if (some(outdated)) schedule()
    else report()
    return { applied }
  }
  function fill(source: Source) {
    const pending = load([source])
      .then(async ({ applied }) => {
        if (applied !== true) await applied
      })
      .finally(() => {
        if (source.pending === pending) source.pending = undefined
      })
    source.pending = pending
    // Who waits for a first read gets its error. Rows that are shown stay until a read succeeds.
    pending.catch((error) => {
      if (sources.has(source)) report(error)
    })
  }
  function add(wanted: Condition[], page?: Page) {
    const source: Source = { wanted, page, keys: new Set(), users: 0 }
    sources.add(source)
    fill(source)
    return source
  }

  // A read also holds up writers. Wait for as long as the last one took before the next, up to a
  // second.
  function schedule() {
    if (timer !== undefined || refreshing || !ready || closed) return
    timer = setTimeout(refresh, Math.max(0, rest - performance.now()))
  }
  async function refresh() {
    timer = undefined
    const list = [...sources].filter(outdated)
    if (!list.length) return
    refreshing = true
    const start = performance.now()
    let error: unknown
    try {
      await load(list)
    } catch (reason) {
      // The next commit or reconcile() tries again.
      error = reason
    }
    const now = performance.now()
    // A page that the browser suspended during the read would otherwise wait as long again.
    rest = now + Math.min(now - start, 1000)
    refreshing = false
    if (error) report(error)
    else if (some(outdated)) schedule()
  }
  function invalidate() {
    for (const source of sources) source.stale = true
    schedule()
  }

  function apply(changes: Commit['changes']) {
    const work: (() => void)[] = []
    for (const { key: id, value, deleted } of changes) {
      let held = loose.has(id as Key),
        wanted = false
      for (const { wanted: list, page, keys } of sources) {
        held ||= keys.has(id as Key)
        if (
          !deleted &&
          list.every(({ test }) => test(value)) &&
          (!page || inside(page, value[page.field]))
        ) {
          keys.add(id as Key)
          wanted = true
        } else keys.delete(id as Key)
      }
      if (wanted) work.push(() => sync.write({ type: 'update', value }))
      else if (held) work.push(() => sync.write({ type: 'delete', key: id as Key }))
    }
    if (!work.length) return
    // A page that lost a row needs the one that follows, and a long one is cut again.
    for (const source of sources) {
      const { page, keys, reading } = source
      if (!page || reading) continue
      if ((page.to !== undefined && keys.size < page.size) || keys.size > page.most) fill(source)
    }
    sync.begin()
    for (const write of work) write()
    sync.commit()
  }
  // Commits on this page name their rows, and those of other tabs only their tables.
  function changed({ changes, revision: number, external }: Commit) {
    const known = revision
    if (number && known !== undefined && number <= known) return
    if (number) revision = number
    const relevant = changes.filter((change) => change.table === name),
      rows = external ? [] : relevant.filter((change) => change.key !== undefined)
    if (rows.length) apply(rows)
    if (rows.length < relevant.length || (number && known !== undefined && number > known + 1))
      invalidate()
    else if (some(outdated)) schedule()
  }
  // A browser drops the messages for a page that it has suspended.
  async function reconcile() {
    try {
      const current = (await db.metadata<number>('revision')) ?? 0
      if (current > revision!) {
        revision = current
        invalidate()
      } else if (some(outdated)) schedule()
      else report()
    } catch (error) {
      report(error)
    }
  }

  function resolve(options: LoadSubsetOptions): Source[] {
    const { cursor, limit, offset = 0, subscription } = options,
      wanted = conditions(options.where)
    if (limit === 0 || wanted.some(({ values }) => values?.length === 0)) return []
    const complete = (list: Condition[]) =>
      some((source) => !source.page && implies(list, source.wanted))
    const held = complete(wanted)
    if (held) return [held]
    const order = ordering(options)
    if (!order) {
      // After a page, TanStack DB asks for all rows with its last value.
      const part = some(
        ({ page, loaded, wanted: others }) =>
          page &&
          loaded &&
          implies(wanted, others) &&
          wanted.some(({ key: id, field, values }) =>
            field === page.field && values
              ? values.every((value) => inside(page, value))
              : id === page.last?.key && inside(page, null),
          ),
      )
      return [part ?? add(wanted)]
    }
    const { field, desc, lexical, nullsLast } = order
    const start = cursor && position(cursor, field),
      plan = search(table, wanted, order)
    if (
      !plan ||
      (cursor && start === undefined) ||
      plan.requires.some((other) => other !== field && nullable[other])
    )
      return [add(wanted)]
    // While a change of a row is being saved, TanStack DB can take a row that another query holds for
    // the end of a page. The rows before it are missing then, so this page starts with the first row.
    const next =
      cursor &&
      ((start === null && !nullsLast) ||
        [...demands].some(
          ([other, list]) =>
            other.orderBy &&
            other.subscription === subscription &&
            list.some(({ page, loaded }) => page && loaded && inside(page, start)),
        ))
    // The rows without a value were the last ones.
    if (next && start === null && nullsLast) return []
    const from = next ? (start ?? undefined) : undefined,
      size = limit! + (next ? 0 : offset),
      missing = nullable[field] ? lacking(field) : undefined,
      last = nullsLast ? missing : undefined
    const page =
      some(
        ({ page, loaded, wanted: others }) =>
          page &&
          page.field === field &&
          page.desc === desc &&
          page.lexical === lexical &&
          !page.last === !last &&
          (page.from === undefined || from === undefined
            ? page.from === from
            : !indexedDB.cmp(page.from, from)) &&
          (page.size >= size || (loaded && page.to === undefined)) &&
          implies(wanted, others) &&
          implies(others, wanted),
      ) ?? add(wanted, { field, desc, lexical, size, from, last, most: size })
    if (!missing || last || next) return [page]
    const first = [...wanted, missing]
    return [complete(first) ?? add(first), page]
  }
  function release(list: Source[]) {
    for (const source of list) if (!--source.users) drop(source)
    sweepSoon()
  }

  const stop = db.observe(changed, { detailed: true })
  const interval = setInterval(reconcile, typeof BroadcastChannel === 'undefined' ? 1000 : 30000)
  globalThis.addEventListener?.('online', reconcile)
  globalThis.document?.addEventListener('visibilitychange', reconcile)
  function cleanup() {
    closed = true
    for (const { keys } of sources) for (const id of keys) loose.add(id)
    stop()
    clearInterval(interval)
    clearTimeout(timer)
    globalThis.removeEventListener?.('online', reconcile)
    globalThis.document?.removeEventListener('visibilitychange', reconcile)
  }
  db.metadata<number>('revision').then(
    (current = 0) => {
      if (closed) return
      revision = current
      ready = true
      sync.markReady()
      sweepSoon()
      if (some(outdated)) schedule()
    },
    (error) => {
      if (closed) return
      cleanup()
      sync.fail(error)
    },
  )
  return {
    cleanup,
    loadSubset(options) {
      const list = resolve(options),
        previous = demands.get(options)
      for (const source of list) source.users++
      demands.set(options, list)
      if (previous) release(previous)
      const pending = list.flatMap((source) => source.pending ?? [])
      return pending.length ? Promise.all(pending).then(() => {}) : true
    },
    unloadSubset(options) {
      const list = demands.get(options)
      demands.delete(options)
      if (list) release(list)
    },
  }
}
