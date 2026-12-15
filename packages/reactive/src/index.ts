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
  private stop?: () => void
  private revision?: number
  constructor(readonly query: ReadableQuery<T>) {}
  private publish(state: State<T>) {
    this.state = state
    for (const notify of this.listeners) notify()
  }
  refresh = async () => {
    this.controller?.abort()
    const request = (this.controller = new AbortController())
    try {
      const data = await this.query.toArray(request.signal)
      if (!request.signal.aborted) this.publish({ data, loading: false })
    } catch (error) {
      if (!request.signal.aborted) this.publish({ data: this.state.data, error, loading: false })
    } finally {
      if (this.controller === request) this.controller = undefined
    }
  }
  private patch(change: Change) {
    const q = this.query,
      rows = this.state.data,
      limit = q.settings.limit ?? Infinity
    if (this.controller || this.state.error || this.state.loading || change.key === undefined)
      return false
    const key = q.definition.key
    const pos = rows.findIndex((row) => indexedDB.cmp((row as any)[key], change.key!) === 0)
    const matches = !change.deleted && q.matches(change.value)
    if (pos < 0 && !matches) return true
    if (
      pos >= 0 &&
      rows.length === limit &&
      (!matches || q.compare(change.value, rows[rows.length - 1]) > 0)
    )
      return false
    if (pos < 0 && rows.length === limit && q.compare(change.value, rows[rows.length - 1]) > 0)
      return true
    const data = rows.slice()
    if (pos >= 0) data.splice(pos, 1)
    if (matches) {
      data.push(change.value)
      data.sort((a, b) => q.compare(a, b))
      if (data.length > limit) data.pop()
    }
    this.publish({ data, loading: false })
    return true
  }
  private changed = ({ changes, revision, external }: Commit) => {
    const q = this.query
    if (revision && this.revision !== undefined && revision <= this.revision) return
    const gap = this.revision !== undefined && revision > this.revision + 1
    if (revision) this.revision = revision
    const relevant = changes.filter((c) => c.table === q.name)
    if (!gap && !relevant.length) return
    if (!gap && !external && relevant.length === 1) {
      try {
        if (this.patch(relevant[0])) {
          q.db.report('patch', q.name)
          return
        }
      } catch {}
    }
    q.db.report(
      'invalidate',
      q.name + (gap ? ' missed commit' : external ? ' remote commit' : ' refill'),
    )
    void this.refresh()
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
      const stop = q.db.observe(this.changed)
      const timer = setInterval(this.reconcile, typeof BroadcastChannel === 'undefined' ? 1000 : 30000)
      globalThis.addEventListener?.('online', this.reconcile)
      globalThis.document?.addEventListener('visibilitychange', this.reconcile)
      this.stop = () => {
        this.controller?.abort()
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
