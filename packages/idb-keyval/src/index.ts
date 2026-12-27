import { standard, owned, promisifyRequest, type UseStore } from './store.js'
export { createStore, promisifyRequest, type UseStore } from './store.js'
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

type Write = (store: IDBObjectStore, current: any) => IDBRequest | void
type Settle = (tx: IDBTransaction, request: IDBRequest | void) => Promise<void>
// A submit function that returns its request has nothing else to send. Only that transaction is
// committed early. Firefox would keep the other records of a committed batch when one of them
// fails, for example without enough space.
function write(use: UseStore, submit: Write, read?: (store: IDBObjectStore) => IDBRequest) {
  return use('readwrite', async (store) => {
    const tx = store.transaction
    let request
    // Only update awaits an IDB request. Never wait for a user promise in a transaction.
    try {
      request = submit(store, read && (await promisifyRequest(read(store))))
      if (request && owned.has(use)) tx.commit?.()
    } catch (error) {
      tx.abort()
      throw error
    }
    return (promisifyRequest as Settle)(tx, request)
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
    (store, value) => store.put(updater(value), key),
    (store) => store.get(key),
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
  return use('readonly', async (store) => {
    const keys = store.getAllKeys()
    // IDB requests run in issue order. The keys are ready when getAll resolves.
    const data = await promisifyRequest<V[]>(store.getAll())
    return keys.result.map((key, i): [K, V] => [key as K, data[i]])
  })
}
