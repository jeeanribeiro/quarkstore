/** A caller may supply an existing store provider, including one created by idb-keyval. */
export type UseStore = <T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => T | PromiseLike<T>,
) => Promise<T>

export function promisifyRequest<T = undefined>(target: IDBRequest<T> | IDBTransaction): Promise<T> {
  return new Promise((resolve, reject) => {
    // Preserve handlers already installed by the owner of a custom request.
    if ('result' in target) {
      target.addEventListener('success', () => resolve(target.result), { once: true })
      target.addEventListener('error', () => reject(target.error), { once: true })
    } else {
      target.addEventListener('complete', () => resolve(undefined as T), { once: true })
      target.addEventListener(
        'abort',
        () => reject(target.error ?? new DOMException('Aborted', 'AbortError')),
        { once: true },
      )
    }
  })
}

// Only the provider that owns a transaction may request an early commit.
const owned = new WeakSet<UseStore>()
export function createStore(dbName: string, storeName: string): UseStore {
  let connection: Promise<IDBDatabase> | undefined
  function connect() {
    const request = indexedDB.open(dbName)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName)
    const opened = promisifyRequest(request)
    const reset = () => {
      if (connection === opened) connection = undefined
    }
    opened.then((db) => {
      db.onclose = reset
      db.onversionchange = () => {
        reset()
        db.close()
      }
    }, reset)
    return opened
  }

  const use: UseStore = async (mode, run) => {
    const db = await (connection ??= connect())
    return run(db.transaction(storeName, mode).objectStore(storeName))
  }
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
  return use('readonly', (store) => {
    // One completion listener for the batch. Duplicate keys still yield separate clones.
    const requests = keys.map((key) => store.get(key))
    return promisifyRequest(store.transaction).then(() => requests.map((request) => request.result))
  })
}

type Write = (store: IDBObjectStore, fail: (reason: unknown) => void) => void
function write(use: UseStore, submit: Write, deferred = false) {
  return use('readwrite', (store) => {
    const tx = store.transaction
    // A synchronous clone/key error does not abort previously enqueued puts by itself.
    let failure: { reason: unknown } | undefined
    function fail(reason: unknown) {
      failure = { reason }
      tx.abort()
    }
    const completed = promisifyRequest(tx).catch((error) => {
      throw failure ? failure.reason : error
    })
    try {
      submit(store, fail)
      if (!deferred && owned.has(use)) tx.commit?.()
    } catch (error) {
      fail(error)
    }
    return completed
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
  return write(
    use,
    (store, fail) => {
      const read = store.get(key)
      read.onsuccess = () => {
        try {
          store.put(updater(read.result), key)
          if (owned.has(use)) store.transaction.commit?.()
        } catch (error) {
          fail(error)
        }
      }
    },
    true,
  )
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
  return use('readonly', (store) => {
    const keys = store.getAllKeys()
    const values = store.getAll()
    return promisifyRequest(store.transaction).then(() => {
      const data = values.result
      return keys.result.map((key, i): [K, V] => [key as K, data[i]])
    })
  })
}
