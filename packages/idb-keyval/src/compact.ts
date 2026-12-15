import type { UseStore } from './store.js'
export type { UseStore } from './store.js'

// This entry follows idb-keyval's implicit commit and event property contract.
// Keep it independent of the main entry's ownership registry and early commits.
const request = <T = undefined>(target: IDBRequest<T> | IDBTransaction) =>
  new Promise<T>((resolve, reject) => {
    ;(target as IDBTransaction).oncomplete = (target as IDBRequest).onsuccess = () =>
      resolve((target as IDBRequest<T>).result)
    ;(target as IDBTransaction).onabort = (target as IDBRequest).onerror = (event: Event) =>
      reject((event.target as IDBRequest).error)
  })

export const createStore = (dbName: string, storeName: string): UseStore => {
  let connection: Promise<IDBDatabase> | null | void
  return (mode, run) => {
    if (!connection) {
      const open = indexedDB.open(dbName)
      open.onupgradeneeded = () => open.result.createObjectStore(storeName)
      connection = request(open)
      connection.then(
        (db) =>
          (db.onversionchange = db.onclose =
            () => {
              // close() returns undefined, so the next use opens a new connection.
              connection = db.close()
            }),
        () => (connection = null),
      )
    }
    return connection.then((db) => run(db.transaction(storeName, mode).objectStore(storeName)))
  }
}

const standard = /* @__PURE__ */ createStore('keyval-store', 'keyval')

export const setMany = (
  entries: readonly (readonly [IDBValidKey, any])[],
  use = standard,
): Promise<void> =>
  use('readwrite', (store) => {
    // A synchronous clone or invalid-key error must undo earlier puts too.
    try {
      for (const [key, value] of entries) store.put(value, key)
    } catch (error) {
      store.transaction.abort()
      throw error
    }
    return request(store.transaction)
  })

export const get = <T = any>(key: IDBValidKey, use = standard): Promise<T | undefined> =>
  use('readonly', (store) => request(store.get(key)))

export const set = (key: IDBValidKey, value: any, use = standard): Promise<void> =>
  use('readwrite', (store) => request(store.put(value, key).transaction!))

export const getMany = <T = any>(
  keys: readonly IDBValidKey[],
  use = standard,
): Promise<(T | undefined)[]> =>
  use('readonly', (store) => Promise.all(keys.map((key) => request(store.get(key)))))
