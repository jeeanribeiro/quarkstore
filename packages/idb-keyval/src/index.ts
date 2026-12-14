/** A caller may supply an existing store provider, including one created by idb-keyval. */
export type UseStore = <T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => T | PromiseLike<T>,
) => Promise<T>

export function promisifyRequest<T = undefined>(target: IDBRequest<T> | IDBTransaction): Promise<T> {
  return new Promise((resolve, reject) => {
    const request = 'result' in target
    // Both event types have a single terminal success or failure.
    target.addEventListener(request ? 'success' : 'complete', () => resolve((target as IDBRequest<T>).result), { once: true })
    target.addEventListener(request ? 'error' : 'abort', () => reject(target.error ?? new DOMException('', 'AbortError')), { once: true })
  })
}

const owned = new WeakSet<UseStore>()

export function createStore(dbName: string, storeName: string): UseStore {
  let connection: Promise<IDBDatabase> | undefined
  const use: UseStore = async (mode, run) => {
    if (!connection) {
      const request = indexedDB.open(dbName)
      request.onupgradeneeded = () => request.result.createObjectStore(storeName)
      connection = promisifyRequest(request)
      const reset = () => (connection = undefined)
      connection.then((db) => {
        db.onclose = db.onversionchange = () => {
          reset()
          db.close()
        }
      }, reset)
    }
    return run((await connection).transaction(storeName, mode).objectStore(storeName))
  }
  // A wrapped provider does not own the entire transaction, even when it copies the properties.
  owned.add(use)
  return use
}

// Creating this function is safe on the server. Only an operation opens IndexedDB.
const standard = createStore('keyval-store', 'keyval')

export function get<T = any>(key: IDBValidKey, use: UseStore = standard): Promise<T | undefined> {
  return use('readonly', (store) => promisifyRequest(store.get(key)))
}

export function getMany<T = any>(
  keys: readonly IDBValidKey[],
  use: UseStore = standard,
): Promise<(T | undefined)[]> {
  // Resolve on request success. Waiting for transaction completion also
  // waits for unrelated requests queued by the caller's provider.
  return use('readonly', (store) => Promise.all(keys.map((key) => promisifyRequest(store.get(key)))))
}

type Write = (store: IDBObjectStore, current: any) => void
function write(use: UseStore, submit: Write, read?: (store: IDBObjectStore) => IDBRequest) {
  return use('readwrite', async (store) => {
    const tx = store.transaction
    // Only update awaits an IDB request. Never wait for a user promise in a transaction.
    const current = read && (await promisifyRequest(read(store)))
    try {
      submit(store, current)
      // Only directly selected built-in providers can commit early.
      if (owned.has(use)) tx.commit?.()
    } catch (error) {
      tx.abort()
      throw error
    }
    return promisifyRequest(tx)
  })
}

export function set(key: IDBValidKey, value: any, use: UseStore = standard): Promise<void> {
  return write(use, (store) => store.put(value, key))
}

export function setMany(
  entries: readonly (readonly [IDBValidKey, any])[],
  use: UseStore = standard,
): Promise<void> {
  return write(use, (store) => {
    for (const [key, value] of entries) store.put(value, key)
  })
}

export function update<T = any>(
  key: IDBValidKey,
  updater: (value: T | undefined) => T,
  use: UseStore = standard,
): Promise<void> {
  return write(use, (store, value) => store.put(updater(value), key), (store) => store.get(key))
}

export function del(key: IDBValidKey, use: UseStore = standard): Promise<void> {
  return write(use, (store) => store.delete(key))
}

export function delMany(keys: readonly IDBValidKey[], use: UseStore = standard): Promise<void> {
  return write(use, (store) => {
    for (const key of keys) store.delete(key)
  })
}

export function clear(use: UseStore = standard): Promise<void> {
  return write(use, (store) => store.clear())
}

export function keys<K extends IDBValidKey>(use: UseStore = standard): Promise<K[]> {
  return use('readonly', (store) => promisifyRequest(store.getAllKeys())) as Promise<K[]>
}

export function values<T = any>(use: UseStore = standard): Promise<T[]> {
  return use('readonly', (store) => promisifyRequest(store.getAll()))
}

export function entries<K extends IDBValidKey, V = any>(use: UseStore = standard): Promise<[K, V][]> {
  return use('readonly', async (store) => {
    const keys = store.getAllKeys()
    // IDB requests run in issue order. The keys are ready when getAll resolves.
    const data = await promisifyRequest<V[]>(store.getAll())
    return keys.result.map((key, i): [K, V] => [key as K, data[i]])
  })
}
