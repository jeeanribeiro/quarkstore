import { engine, drop, written, type Options } from './engine.js'
import { make, type Store } from './store.js'
export const INDEXEDDB = 'asyncStorage'
export type CompatOptions = Options & {
  driver?: string | string[]
  version?: number
  description?: string
  size?: number
  /** Refuse to create a missing database/store during a staged migration. */
  existingOnly?: boolean
}
type Callback<T> = (error: any, value: T) => void
type Simple = (err?: any) => void

function callback<T>(promise: Promise<T>, cb?: Callback<T>) {
  if (cb)
    promise.then(
      (value) => cb(null, value),
      (err) => cb(err, undefined as T),
    )
  return promise
}
function decode<T>(v: any): T | null {
  if (v?.__local_forage_encoded_blob && typeof v.data === 'string') {
    const bytes = Uint8Array.from(atob(v.data), (c) => c.charCodeAt(0))
    return new Blob([bytes], { type: v.type }) as T
  }
  return v ?? null
}
const detect = 'local-forage-detect-blob-support'
// Some private browser contexts accept FileReader but refuse IndexedDB Blob writes.
// Roll back the probe, including on success. Never mutate application records.
function nativeBlobs(db: IDBDatabase) {
  if (!db.objectStoreNames.contains(detect)) return Promise.resolve(false)
  return new Promise<boolean>((resolve) => {
    const tx = db.transaction(detect, 'readwrite')
    let supported = false
    tx.onabort = () => resolve(supported)
    try {
      const req = tx.objectStore(detect).put(new Blob(['probe']), 'key')
      req.onsuccess = () => {
        supported = true
        tx.abort()
      }
    } catch {
      tx.abort()
    }
  })
}
async function encode(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return { __local_forage_encoded_blob: true, data: btoa(binary), type: blob.type }
}
function validate(o: CompatOptions) {
  if (
    o.driver !== undefined &&
    o.driver !== INDEXEDDB &&
    !(Array.isArray(o.driver) && o.driver.length === 1 && o.driver[0] === INDEXEDDB)
  )
    throw new TypeError('Only the localForage IndexedDB driver is supported')
  if (o.version !== undefined && (!Number.isSafeInteger(o.version) || o.version < 1))
    throw new RangeError('Invalid database version')
}

export function createInstance(options: CompatOptions = {}) {
  validate(options)
  const settings: CompatOptions = {
    name: 'localforage',
    storeName: 'keyvaluepairs',
    version: 1,
    driver: INDEXEDDB,
    ...options,
  }
  let e: ReturnType<typeof engine> | undefined
  let store: Store | undefined
  let blobSupport: boolean | undefined
  function get() {
    if (!store) {
      e = engine({
        ...settings,
        setup(db) {
          if (!db.objectStoreNames.contains(detect)) db.createObjectStore(detect)
        },
      })
      store = make(e)
    }
    return store
  }
  function config(): CompatOptions
  function config<K extends keyof CompatOptions>(key: K): CompatOptions[K]
  function config(value: CompatOptions): true | Error
  function config(value?: CompatOptions | keyof CompatOptions) {
    if (!value) return { ...settings }
    if (typeof value === 'string') return settings[value]
    if (store) return new Error('Already initialized')
    validate(value)
    Object.assign(settings, value)
    if (value.storeName) settings.storeName = value.storeName.replace(/\W/g, '_')
    return true as const
  }
  return {
    INDEXEDDB,
    LOCALSTORAGE: 'localStorageWrapper',
    WEBSQL: 'webSQLStorage',
    createInstance,
    config,
    driver: () => INDEXEDDB,
    supports: (driver: string) => driver === INDEXEDDB && typeof indexedDB !== 'undefined',
    setDriver(driver: string | string[], ok?: () => void, fail?: (e: unknown) => void) {
      const result = Promise.resolve().then(() => validate({ driver }))
      if (ok || fail) result.then(ok, fail)
      return result
    },
    ready(cb?: Simple) {
      return callback(
        get()
          .count()
          .then(() => {}),
        cb,
      )
    },
    getItem<T = unknown>(key: string, cb?: Callback<T | null>) {
      return callback(
        get()
          .get(String(key))
          .then(decode<T>),
        cb,
      )
    },
    setItem<T>(key: string, value: T, cb?: Callback<T>) {
      const db = get()
      if (typeof Blob !== 'undefined' && value instanceof Blob) {
        let stored: unknown = value
        const write = e!.submit<void>(
          'readwrite',
          (s) => {
            s.put(stored, String(key))
            return written
          },
          true,
          async (conn) => {
            blobSupport ??= await nativeBlobs(conn)
            if (!blobSupport) stored = await encode(value)
          },
        )
        return callback(
          write.then(() => value as T),
          cb,
        )
      }
      return callback(
        db.set(String(key), value ?? undefined).then(() => (value ?? null) as T),
        cb,
      )
    },
    removeItem(key: string, cb?: Simple) {
      return callback(get().delete(String(key)), cb)
    },
    clear(cb?: Simple) {
      return callback(get().clear(), cb)
    },
    length(cb?: Callback<number>) {
      return callback(get().count(), cb)
    },
    keys(cb?: Callback<string[]>) {
      return callback(get().keys(), cb)
    },
    key(index: number, cb?: Callback<string | null>) {
      get()
      return callback(
        e!.submit<string | null>('readonly', (s, fail) => {
          let key: string | null = null
          if (index >= 0) {
            const req = s.openKeyCursor()
            let skip = index
            req.onsuccess = () => {
              try {
                const cursor = req.result
                if (cursor && skip) {
                  cursor.advance(skip)
                  skip = 0
                } else if (cursor) key = String(cursor.key)
              } catch (err) {
                fail(err)
              }
            }
          }
          return () => key
        }),
        cb,
      )
    },
    iterate<T = unknown, R = unknown>(
      fn: (value: T, key: string, n: number) => R | undefined,
      cb?: Callback<R | undefined>,
    ) {
      get()
      return callback(
        e!.submit<R | undefined>('readonly', (s, fail) => {
          let n = 0,
            result: R | undefined
          const req = s.openCursor()
          req.onsuccess = () => {
            try {
              const cursor = req.result
              if (!cursor) return
              result = fn(decode<T>(cursor.value) as T, String(cursor.key), ++n)
              if (result === undefined) cursor.continue()
            } catch (err) {
              fail(err)
            }
          }
          return () => result
        }),
        cb,
      )
    },
    dropInstance(input?: CompatOptions | Simple, cb?: Simple) {
      const o = typeof input === 'object' ? input : {}
      validate(o)
      const target = o.name ?? settings.name!
      const key = o.name !== undefined ? o.storeName : (o.storeName ?? settings.storeName)
      return callback(drop(target, key, settings.onBlocked), typeof input === 'function' ? input : cb)
    },
    close() {
      store?.close()
      store = undefined
      e = undefined
    },
  }
}
const localforage = createInstance()
export default localforage
