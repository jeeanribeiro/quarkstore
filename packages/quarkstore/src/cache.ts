import { engine } from './engine.js'
export interface CacheOptions<T> {
  /** Use the IndexedDB factory of a dedicated Storage Bucket. */
  factory?: IDBFactory
  name?: string
  ttl?: number
  maxEntries?: number
  maxBytes?: number
  sizeOf?: (value: T, key: string) => number
  onBlocked?: (name: string) => void
}
type State = { count: number; bytes: number; clock: number }
type Item<T> = { value: T; expires?: number; rank: number; size: number }
function natural(n: number) {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('Expected non-negative safe integer')
  return n
}
function jsonSize(v: unknown) {
  if (v instanceof Blob) return v.size
  if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) return v.byteLength
  const json = JSON.stringify(v)
  if (json === undefined) throw new TypeError('Provide sizeOf for non-JSON data')
  return new TextEncoder().encode(json).length
}
/** TTL in milliseconds. Zero expires immediately. Each named cache owns a separate database. */
export function createCache<T = unknown>(options: CacheOptions<T> = {}) {
  const { name = 'default', maxEntries, maxBytes, ttl, sizeOf = jsonSize, onBlocked } = options
  for (const v of [maxEntries, maxBytes, ttl]) if (v !== undefined) natural(v)
  const e = engine({
    name: 'quarkstore-cache:' + name,
    storeName: 'items',
    onBlocked,
    cache: true,
    factory: options.factory,
    setup(_, s) {
      s.createIndex('expires', 'expires')
      s.createIndex('rank', 'rank')
    },
  })

  // Numeric key 0 holds totals, has no indexed fields and cannot collide with a string key.
  function run<R>(op: 'get' | 'set' | 'delete' | 'stats' | 'purge', key = '', value?: T, age = ttl) {
    return e.submit<R>('readwrite', (s, fail) => {
      if (typeof key !== 'string') throw new TypeError('Expected a string key')
      // The transaction may wait behind another tab. Start the TTL clock only
      // after the first read obtains its snapshot.
      let now: number
      let state: State,
        removed = 0,
        result: unknown
      const guard = (fn: () => void) => () => {
        try {
          fn()
        } catch (err) {
          fail(err)
        }
      }
      const forget = (item: Item<T>) => {
        state.count--
        state.bytes -= item.size
      }
      const remove = (key: IDBValidKey, item: Item<T>) => {
        forget(item)
        removed++
        s.delete(key)
      }
      function save() {
        s.put(state, 0)
      }
      function evict() {
        const full = () =>
          (maxEntries !== undefined && state.count > maxEntries) ||
          (maxBytes !== undefined && state.bytes > maxBytes)
        if (!full()) return save()
        const req = s.index('rank').openCursor()
        req.onsuccess = guard(() => {
          const cursor = req.result!
          remove(cursor.primaryKey, cursor.value)
          if (full()) cursor.continue()
          else save()
        })
      }
      function apply() {
        if (op === 'stats' || op === 'purge') {
          result = op === 'stats' ? { count: state.count, bytes: state.bytes } : removed
          if (removed) save()
          return
        }
        const read = s.get(key)
        read.onsuccess = guard(() => {
          const item: Item<T> | undefined = read.result
          if (op === 'get') {
            if (item) {
              result = item.value
              item.rank = ++state.clock
              s.put(item, key)
            }
          } else {
            const store = op === 'set' && age !== 0
            // A new value replaces the old one without a deletion. WebKit would never end a
            // transaction that refuses a Blob behind another request.
            if (item) {
              if (store) forget(item)
              else remove(key, item)
            }
            if (store) {
              const size = natural(sizeOf(value!, key))
              if (maxBytes !== undefined && size > maxBytes)
                throw new RangeError('Value exceeds maxBytes')
              const expires = age === undefined ? undefined : natural(now + natural(age))
              s.put({ value, expires, rank: ++state.clock, size }, key)
              state.count++
              state.bytes = natural(state.bytes + size)
            }
          }
          evict()
        })
      }
      const meta = s.get(0)
      meta.onsuccess = guard(() => {
        now = Date.now()
        state = meta.result ?? { count: 0, bytes: 0, clock: 0 }
        const req = s.index('expires').openCursor(IDBKeyRange.upperBound(now))
        req.onsuccess = guard(() => {
          const c = req.result
          if (c) {
            remove(c.primaryKey, c.value)
            c.continue()
          } else apply()
        })
      })
      return () => result
    })
  }
  return {
    set: (key: string, value: T, options?: { ttl?: number }) =>
      run<void>('set', key, value, options?.ttl),
    get: (key: string) => run<T | undefined>('get', key),
    delete: (key: string) => run<void>('delete', key),
    stats: () => run<{ count: number; bytes: number }>('stats'),
    purge: () => run<number>('purge'),
    clear: () =>
      e.submit<void>('readwrite', (s) => {
        s.clear()
        return () => {}
      }),
    close: e.close,
  }
}
