import { engine } from './engine.js'
export type Key<S> = Extract<keyof S, string>
export type Pair<S> = { [K in Key<S>]: readonly [K, S[K]] }[Key<S>]
export type Change = { type: 'set' | 'delete' | 'clear'; keys: string[] }
export type Schema = Record<string, unknown>
export interface Store<S extends object = Schema> {
  get<K extends Key<S>>(key: K): Promise<S[K] | undefined>
  set<K extends Key<S>>(key: K, value: S[K]): Promise<void>
  has(key: Key<S>): Promise<boolean>
  delete(key: Key<S>): Promise<void>
  clear(): Promise<void>
  count(): Promise<number>
  keys(): Promise<Key<S>[]>
  entries(options?: { after?: Key<S>; limit?: number }): Promise<Pair<S>[]>
  getMany<const A extends readonly Key<S>[]>(keys: A): Promise<{ [I in keyof A]: S[A[I]] | undefined }>
  setMany(entries: readonly Pair<S>[]): Promise<void>
  deleteMany(keys: readonly Key<S>[]): Promise<void>
  update<K extends Key<S>>(key: K, fn: (value: S[K] | undefined) => S[K]): Promise<S[K]>
  close(): void
}
function valid(k: string) {
  if (typeof k !== 'string') throw new TypeError('Expected a string key')
  return k
}
const ro = 'readonly',
  rw = 'readwrite'
export function make<S extends object>(
  e: ReturnType<typeof engine>,
  notify?: (event: Change) => void,
): Store<S> {
  const run = e.submit
  const call = <T>(type: Change['type'], keys: string[], promise: Promise<T>) =>
    notify
      ? promise.then((v) => {
          if (keys.length || type === 'clear') notify({ type, keys })
          return v
        })
      : promise
  const done = () => {}
  return {
    get: (key) =>
      run(
        ro,
        (s) => {
          const r = s.get(valid(key))
          return () => r.result
        },
        true,
      ),
    set: (key, value) =>
      call(
        'set',
        [key],
        run<void>(
          rw,
          (s) => {
            s.put(value, valid(key))
            return done
          },
          true,
        ),
      ),
    delete: (key) =>
      call(
        'delete',
        [key],
        run<void>(
          rw,
          (s) => {
            s.delete(valid(key))
            return done
          },
          true,
        ),
      ),
    clear: () =>
      call(
        'clear',
        [],
        run<void>(rw, (s) => {
          s.clear()
          return done
        }),
      ),
    has: (key) =>
      run(
        ro,
        (s) => {
          const r = s.count(valid(key))
          return () => !!r.result
        },
        true,
      ),
    count: () =>
      run(ro, (s) => {
        const r = s.count()
        return () => r.result
      }),
    keys: () =>
      run(ro, (s) => {
        const r = s.getAllKeys()
        return () => r.result
      }),
    entries: ({ after, limit } = {}) =>
      run(ro, (s) => {
        if (limit !== undefined && (!Number.isInteger(limit) || limit < 1))
          throw new RangeError('Invalid limit')
        const q = after === undefined ? undefined : IDBKeyRange.lowerBound(valid(after), true)
        const keys = s.getAllKeys(q, limit),
          values = s.getAll(q, limit)
        return () => keys.result.map((k, i) => [k, values.result[i]])
      }),
    getMany: (keys) => {
      const list = [...keys]
      return run(ro, (s) => {
        const requests = list.map((k) => s.get(valid(k)))
        return () => requests.map((r) => r.result)
      })
    },
    setMany: (entries) => {
      const pairs = entries.map(([k, v]) => [k, v] as const)
      return call(
        'set',
        pairs.map((p) => p[0]),
        run<void>(rw, (s) => {
          for (const [k, v] of pairs) s.put(v, valid(k))
          return done
        }),
      )
    },
    deleteMany: (keys) => {
      const list = [...keys]
      return call(
        'delete',
        list,
        run<void>(rw, (s) => {
          for (const k of list) s.delete(valid(k))
          return done
        }),
      )
    },
    update: (key, fn) =>
      call(
        'set',
        [key],
        run(rw, (s, fail) => {
          const read = s.get(valid(key))
          let value: unknown
          read.onsuccess = () => {
            try {
              value = fn(read.result)
              if (value && typeof (value as PromiseLike<unknown>).then === 'function') {
                Promise.resolve(value).catch(() => {})
                throw new TypeError('Updater must be synchronous')
              }
              s.put(value, key)
            } catch (error) {
              fail(error)
            }
          }
          return () => value
        }),
      ),
    close: e.close,
  }
}
