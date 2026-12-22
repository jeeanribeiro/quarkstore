import type { Database, Change, Commit, Transaction } from '@quarkstore/db'
export interface ReadableQuery<T> {
  db: Database
  name: string
  definition: { key: string }
  settings: { limit?: number }
  matches(row: T): boolean
  compare(a: T, b: T): number
  toArray(signal?: AbortSignal): Promise<T[]>
  explain(): { fields: string[]; sort: boolean }
}
type Snapshot<T> = { data: T; loading: boolean; error?: unknown }
export type State<T> = Snapshot<T[]>
export interface Live<T, Data = T | undefined> {
  getSnapshot(): Snapshot<Data>
  getServerSnapshot(): Snapshot<Data>
  listen(fn: () => void): () => void
  refresh(): Promise<void> | undefined
  subscribe(observer: Observer<T> | ((data: T) => void)): { unsubscribe(): void }
}
export type StatusSource<T> = { getStatus(): T; subscribe(listener: (state: T) => void): () => void }
type Observer<T> = { next: (data: T) => void; error?: (error: unknown) => void }
// Report an error that nobody handles like any uncaught error. What a subscriber throws must
// not stop the others, or pass for a failed read or mutation.
function report(error: unknown) {
  queueMicrotask(() => {
    throw error
  })
}
function call(fn: () => void) {
  try {
    fn()
  } catch (error) {
    report(error)
  }
}
const groups = new WeakMap<Database, Map<string | symbol, Channel>>()
function fingerprint(value: any): string {
  if (value instanceof Date) return 'D' + +value
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value))
    return (
      'B' +
      Array.from(
        value instanceof ArrayBuffer
          ? new Uint8Array(value)
          : new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
      )
    )
  if (Array.isArray(value)) return JSON.stringify(value.map(fingerprint))
  if (value && typeof value === 'object')
    return JSON.stringify(
      Object.keys(value)
        .sort()
        .map((k) => [k, fingerprint(value[k])]),
    )
  return typeof value + ':' + String(value)
}
export function queryKey(q: ReadableQuery<any>) {
  return fingerprint([q.name, q.settings])
}
type Source =
  | ReadableQuery<unknown>
  | {
      db: Database
      name: string
      tables: readonly string[]
      toArray(): Promise<unknown>
    }
class Channel {
  listeners = new Set<() => void>()
  private controller?: AbortController
  private timer?: ReturnType<typeof setTimeout>
  private missed = false
  private rest = 0
  private stop?: () => void
  private revision?: number
  constructor(
    readonly query: Source,
    readonly key: string | symbol,
    public state: Snapshot<unknown>,
  ) {}
  private publish(state: Snapshot<unknown>) {
    this.state = state
    for (const notify of this.listeners) call(notify)
  }
  private cancel() {
    this.controller?.abort()
    clearTimeout(this.timer)
    this.timer = undefined
    this.missed = false
  }
  refresh = async () => {
    this.cancel()
    const request = (this.controller = new AbortController()),
      start = performance.now()
    try {
      const data = await this.query.toArray(request.signal)
      if (
        !request.signal.aborted &&
        (!('tables' in this.query) ||
          this.state.loading ||
          'error' in this.state ||
          !Object.is(data, this.state.data))
      )
        this.publish({ data, loading: false })
    } catch (error) {
      // Failing again in the same way changes nothing for the subscribers.
      if (
        !request.signal.aborted &&
        !('error' in this.state && String(this.state.error) === String(error))
      )
        this.publish({ data: this.state.data, error, loading: false })
    } finally {
      if (this.controller === request) {
        this.controller = undefined
        const now = performance.now()
        this.rest = now + (now - start)
        if (this.missed) this.invalidate()
      }
    }
  }
  // Let a running read finish and publish, then read once more. Restarting it on each commit
  // would show nothing for as long as another tab keeps writing. A read also blocks writers,
  // so wait for as long as the last one took before starting the next.
  private invalidate() {
    if (this.controller) this.missed = true
    else if (!this.timer) {
      const wait = this.rest - performance.now()
      if (wait > 0) this.timer = setTimeout(this.refresh, wait)
      else void this.refresh()
    }
  }
  private patch(q: ReadableQuery<unknown>, changes: Change[]) {
    if (this.controller || this.timer || this.state.error || this.state.loading) return false
    const { key } = q.definition,
      limit = q.settings.limit ?? Infinity
    const rows = this.state.data as unknown[]
    let data = rows
    for (const change of changes) {
      const id = change.key
      if (id === undefined) return false
      const matches = !change.deleted && q.matches(change.value)
      // A known insertion cannot remove an existing row. For a known update
      // entirely outside this index range even the primary-key search is unnecessary.
      if (!matches && change.known && (change.old === undefined || !q.matches(change.old))) continue
      const pos =
        change.known && change.old === undefined
          ? -1
          : typeof id === 'number' || typeof id === 'string'
            ? data.findIndex((row) => (row as any)[key] === id)
            : data.findIndex((row) => indexedDB.cmp((row as any)[key], id) === 0)
      if (pos < 0 && !matches) continue
      if (data.length === limit && (!matches || q.compare(change.value, data[limit - 1]) > 0)) {
        if (pos < 0) continue
        // An unseen row could be the replacement. Never publish a partial page.
        return false
      }
      if (data === rows) data = rows.slice()
      if (pos >= 0) {
        if (matches && q.compare(data[pos], change.value) === 0) {
          data[pos] = change.value
          continue
        }
        data.splice(pos, 1)
      }
      if (matches) {
        let lo = 0,
          hi = data.length
        while (lo < hi) {
          const mid = (lo + hi) >>> 1
          if (q.compare(data[mid], change.value) < 0) lo = mid + 1
          else hi = mid
        }
        data.splice(lo, 0, change.value)
        if (data.length > limit) data.pop()
      }
    }
    if (data !== rows) this.publish({ data, loading: false })
    return true
  }
  private changed = ({ changes, revision, external }: Commit) => {
    const q = this.query
    if (revision && this.revision !== undefined && revision <= this.revision) return
    const gap = this.revision !== undefined && revision > this.revision + 1
    if (revision) this.revision = revision
    if ('tables' in q) {
      if (gap || changes.some((c) => q.tables.includes(c.table))) this.invalidate()
      return
    }
    const relevant =
      changes.length === 1 && changes[0].table === q.name
        ? changes
        : changes.filter((c) => c.table === q.name)
    if (!gap && !relevant.length) return
    if (!gap && !external && relevant.length <= 64) {
      try {
        if (this.patch(q, relevant)) {
          q.db.report('patch', q.name)
          return
        }
      } catch {}
    }
    q.db.report(
      'invalidate',
      q.name + (gap ? ' missed commit' : external ? ' remote commit' : ' refill'),
    )
    this.invalidate()
  }
  private reconcile = async () => {
    try {
      const current = (await this.query.db.metadata<number>('revision')) ?? 0
      const first = this.revision === undefined
      if (
        this.listeners.size &&
        (first ||
          current > this.revision! ||
          // A browser can abort a read when it suspends the page. No commit would repeat it.
          (('error' in this.state || this.state.loading) && !this.controller && !this.timer))
      ) {
        this.revision = current
        if (first) await this.refresh()
        else this.invalidate()
      }
    } catch (error) {
      if (this.listeners.size) this.publish({ ...this.state, error, loading: false })
    }
  }
  listen = (fn: () => void) => {
    this.listeners.add(fn)
    const q = this.query
    if (this.listeners.size === 1) {
      q.db.report('subscribe', q.name)
      const stop = q.db.observe(this.changed, { detailed: true })
      const timer = setInterval(this.reconcile, typeof BroadcastChannel === 'undefined' ? 1000 : 30000)
      globalThis.addEventListener?.('online', this.reconcile)
      globalThis.document?.addEventListener('visibilitychange', this.reconcile)
      this.stop = () => {
        this.cancel()
        stop()
        clearInterval(timer)
        globalThis.removeEventListener?.('online', this.reconcile)
        globalThis.document?.removeEventListener('visibilitychange', this.reconcile)
        q.db.report('unsubscribe', q.name)
      }
      void this.reconcile()
    }
    return () => {
      if (this.listeners.delete(fn) && !this.listeners.size) {
        this.stop?.()
        this.revision = undefined
        groups.get(q.db)?.delete(this.key)
      }
    }
  }
}
export function live<D extends Database, N extends keyof D['options']['tables'] & string, T>(
  db: D,
  tables: readonly N[],
  read: (tx: Transaction<D['options']['tables'], N, 'readonly'>) => T | PromiseLike<T>,
): Live<T>
export function live<T>(query: ReadableQuery<T>): Live<T[], T[]>
export function live(
  input: Database | ReadableQuery<unknown>,
  tables?: readonly string[],
  read?: (tx: never) => unknown,
): Live<unknown> {
  const db = input as Database
  const query: Source = tables
    ? {
        db,
        tables,
        name: tables.join(','),
        toArray: () => db.transaction(tables, read as () => unknown, { mode: 'readonly' }),
      }
    : (input as ReadableQuery<unknown>)
  // Separate computations can capture different values for the same tables.
  const key = 'tables' in query ? Symbol() : queryKey(query)
  const initial: Snapshot<unknown> = { loading: true, data: tables ? undefined : [] }
  const current = () => groups.get(query.db)?.get(key)
  const snapshot = () => current()?.state ?? initial
  const listen = (fn: () => void) => {
    let channel = current()
    if (!channel) {
      if (!groups.has(query.db)) groups.set(query.db, new Map())
      channel = new Channel(query, key, initial)
      groups.get(query.db)!.set(key, channel)
    }
    return channel.listen(fn)
  }
  return {
    getSnapshot: snapshot,
    getServerSnapshot: () => initial,
    listen,
    refresh: () => current()?.refresh(),
    subscribe(observer) {
      // An observer can be an object with state of its own. Call its methods on it.
      const target: Observer<unknown> = typeof observer === 'function' ? { next: observer } : observer
      const notify = () => {
        const state = snapshot()
        if ('error' in state) {
          if (target.error) target.error(state.error)
          else report(state.error)
        } else if (!state.loading) target.next(state.data)
      }
      const unsubscribe = listen(notify)
      call(notify)
      return { unsubscribe }
    },
  }
}
export type MutationState<R> = { data?: R; loading: boolean; error?: unknown }
export function mutation<A extends unknown[], R>(work: (...args: A) => Promise<R>) {
  let state: MutationState<R> = { loading: false },
    generation = 0
  const observers = new Set<(s: MutationState<R>) => void>()
  const update = (next: MutationState<R>) => {
    state = next
    for (const fn of observers) call(() => fn(next))
  }
  return {
    getStatus: () => state,
    subscribe(fn: (s: MutationState<R>) => void) {
      observers.add(fn)
      call(() => fn(state))
      return () => {
        observers.delete(fn)
      }
    },
    async mutate(...args: A) {
      const id = ++generation
      update({ loading: true })
      try {
        const data = await work(...args)
        if (id === generation) update({ data, loading: false })
        return data
      } catch (error) {
        if (id === generation) update({ error, loading: false })
        throw error
      }
    },
  }
}
export async function optimistic<T>(apply: () => () => void, commit: () => Promise<T>) {
  const rollback = apply()
  try {
    return await commit()
  } catch (e) {
    rollback()
    throw e
  }
}
