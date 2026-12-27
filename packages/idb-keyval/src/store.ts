/** A caller may supply an existing store provider, including one created by idb-keyval. */
export type UseStore = <T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => T | PromiseLike<T>,
) => Promise<T>

type Promisify = <T = undefined>(target: IDBRequest<T> | IDBTransaction) => Promise<T>

// `request` is the only write of a transaction that was committed early. If the browser refuses
// it, WebKit still completes the transaction and Firefox explains the abort only in the request.
export const promisifyRequest: Promisify = <T>(
  target: IDBRequest<T> | IDBTransaction,
  request: IDBRequest | IDBTransaction = target,
) =>
  new Promise<T>((resolve, reject) => {
    const single = 'result' in target
    const fail = () => reject(request.error ?? target.error ?? new DOMException('', 'AbortError'))
    target.addEventListener(single ? 'success' : 'complete', () =>
      request.error ? fail() : resolve((target as IDBRequest<T>).result),
    )
    target.addEventListener(single ? 'error' : 'abort', fail)
  })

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
