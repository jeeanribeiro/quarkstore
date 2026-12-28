import {
  applyChanges,
  type Database,
  type Change,
  type Commit,
  type Follower,
  type Transaction,
} from '@quarkstore/db'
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
/** A result that can keep itself up to date, such as a summary. */
export interface Followable<T> {
  db: Database
  name: string
  tables: readonly string[]
  settings: object
  follow(): Follower<T>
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
// Results are shared by this text. A value that it cannot tell apart from others would show the
// rows of another query, so it throws.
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
  if (value instanceof Map || value instanceof Set)
    return value.constructor.name + fingerprint([...value])
  const unclear = (what: string) =>
    TypeError('A live query cannot tell ' + what + ' from another. Pass plain data to its functions')
  if (typeof value === 'function' && /^bound /.test(value.name)) throw unclear('a bound function')
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort(),
      type = Object.getPrototypeOf(value)
    // A regular expression or a URL says all about itself as text.
    if (!keys.length && type && type !== Object.prototype) {
      const text = String(value)
      if (text.startsWith('[object ')) throw unclear('this ' + type.constructor?.name)
      return 'S' + text
    }
    return 'O' + JSON.stringify(keys.map((k) => [k, fingerprint(value[k])]))
  }
  return typeof value + ':' + String(value)
}
export function queryKey(q: { name: string; settings: object }) {
  return fingerprint([q.name, q.settings])
}
type Computation = {
  db: Database
  name: string
  tables: readonly string[]
  toArray(): Promise<unknown>
}
type Source = ReadableQuery<unknown> | Followable<unknown> | Computation
class Channel {
  listeners = new Set<() => void>()
  private controller?: AbortController
  private timer?: ReturnType<typeof setTimeout>
  private missed = false
  private rest = 0
  private stop?: () => void
  private revision?: number
  private readonly follower?: Follower<unknown>
  // Commits that arrive while the follower is reading.
  private waiting: Commit[] = []
  constructor(
    readonly query: Source,
    readonly key: string | symbol,
    public state: Snapshot<unknown>,
  ) {
    if ('follow' in query) this.follower = query.follow()
  }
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
  refresh = () =>
    this.load(async (signal) => {
      if (!this.follower) return (this.query as ReadableQuery<unknown>).toArray(signal)
      const { data, revision } = await this.follower.read(signal)
      // Every later commit goes on top of this snapshot, and no earlier one does.
      if (!signal.aborted) this.revision = revision
      return data
    }, true)
  private async load(read: (signal: AbortSignal) => Promise<unknown>, full: boolean) {
    this.cancel()
    const request = (this.controller = new AbortController()),
      start = performance.now()
    try {
      const data = await read(request.signal)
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
        // A page that the browser suspended during the read would otherwise wait as long again.
        if (full) this.rest = now + Math.min(now - start, 1000)
        const waiting = this.waiting.splice(0)
        // The next read includes the commits that waited for this one.
        if (this.missed) this.invalidate()
        else for (const commit of waiting) this.changed(commit)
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
    const data = applyChanges(q, this.state.data as unknown[], changes)
    if (!data) return false
    if (data !== this.state.data) this.publish({ data, loading: false })
    return true
  }
  private follow(follower: Follower<unknown>, changes: Change[], revision: number) {
    if (this.timer || this.state.loading || 'error' in this.state) return false
    try {
      const next = follower.apply(changes, revision)
      if (next instanceof Promise)
        void this.load(async (signal) => {
          const data = await next
          if (data !== undefined) return data
          if (!signal.aborted) this.missed = true
          return this.state.data
        }, false)
      else if (next === undefined) return false
      else if (!Object.is(next, this.state.data)) this.publish({ data: next, loading: false })
      return true
    } catch {
      return false
    }
  }
  private changed = (commit: Commit) => {
    const q = this.query,
      { follower } = this,
      { changes, revision, external } = commit
    if (follower && this.controller) {
      this.waiting.push(commit)
      return
    }
    if (revision && this.revision !== undefined && revision <= this.revision) return
    const gap = this.revision !== undefined && revision > this.revision + 1
    if (revision) this.revision = revision
    if ('tables' in q) {
      const relevant = changes.filter((c) => q.tables.includes(c.table))
      if (!gap && !relevant.length) return
      const followed = follower && !gap && !external && this.follow(follower, relevant, revision)
      if (follower) q.db.report(followed ? 'patch' : 'invalidate', q.name)
      if (!followed) this.invalidate()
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
      const stop = q.db.observe(this.changed, { detailed: true, old: !!this.follower })
      const timer = setInterval(this.reconcile, typeof BroadcastChannel === 'undefined' ? 1000 : 30000)
      globalThis.addEventListener?.('online', this.reconcile)
      globalThis.document?.addEventListener('visibilitychange', this.reconcile)
      this.stop = () => {
        this.cancel()
        // Nobody waits for the commits that arrived during the last read.
        this.waiting.length = 0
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
export function live<T>(result: Followable<T>): Live<T>
export function live(
  input: Database | ReadableQuery<unknown> | Followable<unknown>,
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
    : (input as ReadableQuery<unknown> | Followable<unknown>)
  // Separate computations can capture different values for the same tables.
  const key = 'settings' in query ? queryKey(query) : Symbol()
  const list = !tables && 'toArray' in query
  const initial: Snapshot<unknown> = { loading: true, data: list ? [] : undefined }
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
