/** A caller may supply an existing store provider, including one created by idb-keyval. */
export type UseStore = <T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => T | PromiseLike<T>,
) => Promise<T>

export const promisifyRequest = <T = undefined>(target: IDBRequest<T> | IDBTransaction): Promise<T> => {
  return new Promise((resolve, reject) => {
    const request = 'result' in target
    target.addEventListener(
      request ? 'success' : 'complete',
      () => resolve((target as IDBRequest<T>).result),
      { once: true },
    )
    target.addEventListener(
      request ? 'error' : 'abort',
      () => reject(target.error ?? new DOMException('', 'AbortError')),
      { once: true },
    )
  })
}

export const owned = new WeakSet<UseStore>()

export const createStore = (dbName: string, storeName: string): UseStore => {
  let connection: Promise<IDBDatabase> | undefined
  const use: UseStore = async (mode, run) => {
    if (!connection) {
      const request = indexedDB.open(dbName)
      request.onupgradeneeded = () => request.result.createObjectStore(storeName)
      connection = promisifyRequest(request)
      connection.then(
        (db) => {
          db.onclose = db.onversionchange = () => {
            connection = undefined
            db.close()
          }
        },
        () => (connection = undefined),
      )
    }
    return run((await connection).transaction(storeName, mode).objectStore(storeName))
  }
  // A wrapped provider does not own the entire transaction, even when it copies the properties.
  owned.add(use)
  return use
}

// Creating this function is safe on the server. Only an operation opens IndexedDB.
export const standard = createStore('keyval-store', 'keyval')
