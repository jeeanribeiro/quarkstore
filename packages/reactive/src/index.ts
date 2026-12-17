import type { Database, Change, Commit } from '@quarkstore/db'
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
export type State<T> = { data: T[]; loading: boolean; error?: unknown }
export type StatusSource<T> = { getStatus(): T; subscribe(listener: (state: T) => void): () => void }
type Observer<T> = { next: (data: T[]) => void; error?: (error: unknown) => void }
const groups = new WeakMap<Database, Map<string, Channel<any>>>()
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
class Channel<T> {
  state: State<T> = { loading: true, data: [] }
  listeners = new Set<() => void>()
  private controller?: AbortController
  private timer?: ReturnType<typeof setTimeout>
  private missed = false
  private rest = 0
  private stop?: () => void
  private revision?: number
  constructor(readonly query: ReadableQuery<T>) {}
  private publish(state: State<T>) {
    this.state = state
    for (const notify of this.listeners) notify()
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
      if (!request.signal.aborted) this.publish({ data, loading: false })
    } catch (error) {
      if (!request.signal.aborted) this.publish({ data: this.state.data, error, loading: false })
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
  private patch(changes: Change[]) {
    if (this.controller || this.timer || this.state.error || this.state.loading) return false
    const q = this.query,
      { key } = q.definition,
      limit = q.settings.limit ?? Infinity
    const rows = this.state.data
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
    const relevant =
      changes.length === 1 && changes[0].table === q.name
        ? changes
        : changes.filter((c) => c.table === q.name)
    if (!gap && !relevant.length) return
    if (!gap && !external && relevant.length <= 64) {
      try {
        if (this.patch(relevant)) {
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
      if (this.listeners.size && (this.revision === undefined || current > this.revision)) {
        this.revision = current
        await this.refresh()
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
        groups.get(q.db)?.delete(queryKey(q))
      }
    }
  }
}
export function live<T>(query: ReadableQuery<T>) {
  const key = queryKey(query)
  const initial: State<T> = { loading: true, data: [] }
  const current = () => groups.get(query.db)?.get(key) as Channel<T> | undefined
  const snapshot = () => current()?.state ?? initial
  const listen = (fn: () => void) => {
    let channel = current()
    if (!channel) {
      if (!groups.has(query.db)) groups.set(query.db, new Map())
      channel = new Channel(query)
      groups.get(query.db)!.set(key, channel)
    }
    return channel.listen(fn)
  }
  return {
    getSnapshot: snapshot,
    getServerSnapshot: () => initial,
    listen,
    refresh: () => current()?.refresh(),
    subscribe(observer: Observer<T> | ((rows: T[]) => void)) {
      const notify = () => {
        const { data, loading, error } = snapshot()
        if (error !== undefined) {
          if (typeof observer !== 'function') observer.error?.(error)
        } else if (!loading) (typeof observer === 'function' ? observer : observer.next)(data)
      }
      const unsubscribe = listen(notify)
      notify()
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
    for (const fn of observers) fn(next)
  }
  return {
    getStatus: () => state,
    subscribe(fn: (s: MutationState<R>) => void) {
      observers.add(fn)
      fn(state)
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
