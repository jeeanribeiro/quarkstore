import { createStore, getMany, set } from './index.js'
import { standard, owned, promisifyRequest, type UseStore } from './store.js'

type Entry = readonly [IDBValidKey, unknown]

// Only distinct string keys are eligible. This also rules out compound,
// binary and Date keys with equal IDB values but different JS identities.
function positions(keys: readonly IDBValidKey[]) {
  const map = new Map<string, number>()
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]
    if (typeof key !== 'string' || map.has(key)) return
    map.set(key, i)
  }
  return map
}

/** A successful batch commits together. Recovery writes are independent and
 * can interleave with concurrent writers. Never retry a failed commit. */
export async function setManySettled(
  entries: readonly Entry[],
  use: UseStore = standard,
): Promise<PromiseSettledResult<void>[]> {
  const pairs = entries.map(([key, value]) => [key, value] as const)
  const individual = () => Promise.allSettled(pairs.map(async ([key, value]) => set(key, value, use)))
  if (pairs.length < 2 || !owned.has(use) || !positions(pairs.map(([key]) => key))) return individual()
  const committed = await use(
    'readwrite',
    (store) =>
      new Promise<boolean>((resolve, reject) => {
        const tx = store.transaction
        let failure: unknown
        let retry = false
        // Some engines report only AbortError on the transaction. Preserve
        // the underlying constraint or quota failure without preventing abort.
        tx.onerror = (event) => {
          failure ??= (event.target as IDBRequest).error
        }
        tx.oncomplete = () => resolve(true)
        tx.onabort = () => {
          if (retry && !tx.error) resolve(false)
          else reject(failure ?? tx.error ?? new DOMException('', 'AbortError'))
        }
        // A request success event keeps the transaction active. The Windows
        // WebKit window can delay each pending result by a full scheduler tick.
        const serial = preferBatchWorker()
        let next = 0
        const send = () => {
          try {
            do {
              const [key, value] = pairs[next++]
              const request = store.put(value, key)
              if (serial && next < pairs.length) {
                request.onsuccess = send
                return
              }
            } while (next < pairs.length)
          } catch (error) {
            failure = error
            retry = error instanceof DOMException && error.name === 'DataCloneError'
            try {
              tx.abort()
            } catch {
              reject(error)
            }
            return
          }
          try {
            // With secondary indexes an early commit can suppress the failing
            // request's error event. Let the browser complete those writes.
            if (!store.indexNames.length) tx.commit?.()
          } catch (error) {
            // A failed commit is never safe to repeat, including in an IDB callback.
            reject(error)
          }
        }
        send()
      }),
  )
  return committed ? pairs.map(() => ({ status: 'fulfilled', value: undefined })) : individual()
}

/** Opt-in range probing, with no speculative reads of unrelated values. */
export async function getManyDense<T = any>(
  keys: readonly IDBValidKey[],
  use: UseStore = standard,
): Promise<(T | undefined)[]> {
  const ids = keys.slice()
  if (ids.length < 16 || !owned.has(use)) return getMany<T>(ids, use)
  const index = positions(ids)
  // Numeric keys are already in IDB order. Still probe for missing or intervening fractional keys.
  const first = ids[0]
  if (!index) {
    if (typeof first !== 'number') return getMany<T>(ids, use)
    for (let i = 0; i < ids.length; i++) {
      if (!Number.isSafeInteger(ids[i]) || ids[i] !== first + i) return getMany<T>(ids, use)
    }
  }
  const sorted = index ? Array.from(index.keys()).sort() : ids
  const range = IDBKeyRange.bound(sorted[0], sorted[sorted.length - 1])
  return use('readonly', async (store) => {
    const found = await promisifyRequest(store.getAllKeys(range, ids.length + 1))
    // An integer within the validated interval must be requested. Fractions must never be cloned.
    if (
      index
        ? found.length !== ids.length || found.some((k, i) => k !== sorted[i])
        : found.some((k) => !Number.isInteger(k))
    )
      return Promise.all(ids.map((k) => promisifyRequest<T>(store.get(k))))
    const values = await promisifyRequest<T[]>(store.getAll(range, ids.length))
    if (!index) {
      if (found.length === ids.length) return values
      let j = 0
      return ids.map((k) => (found[j] === k ? values[j++] : undefined))
    }
    const result = new Array<T>(ids.length)
    sorted.forEach((key, i) => {
      result[index.get(key as string)!] = values[i]
    })
    return result
  })
}

/** A scheduling hint only. Never use platform detection to change the transaction contract. */
export function preferBatchWorker(): boolean {
  return (
    typeof window !== 'undefined' &&
    'WebKitPoint' in window &&
    navigator.platform?.startsWith('Win') === true
  )
}

type Result = PromiseSettledResult<void>[]
type Reply = { id: number; results?: Result; error?: { name: string; message: string } }

/**
 * Create one writer for a named store. Only the caller can opt into starting a
 * dedicated worker. Await write() before dependent reads from another context.
 */
export function createBatchWriter(dbName: string, storeName: string, workerFactory?: () => Worker) {
  const store = createStore(dbName, storeName)
  const pending = new Map<
    number,
    { resolve: (result: Result) => void; reject: (error: unknown) => void }
  >()
  let worker: Worker | undefined
  let id = 0
  let closed = false
  function close() {
    closed = true
    worker?.terminate()
    for (const job of pending.values())
      job.reject(
        new Error('Batch worker closed before confirmation. Check stored values before retrying.'),
      )
    pending.clear()
  }
  async function write(entries: readonly Entry[]): Promise<Result> {
    if (closed) throw new Error('Batch writer closed')
    if (!workerFactory || entries.length < 2) return setManySettled(entries, store)
    if (!worker) {
      worker = workerFactory()
      worker.onerror = worker.onmessageerror = close
      worker.onmessage = ({ data }: MessageEvent<Reply>) => {
        const job = pending.get(data.id)
        if (!job) return
        pending.delete(data.id)
        if (data.error) job.reject(new DOMException(data.error.message, data.error.name))
        else if (data.results) job.resolve(data.results)
        else job.reject(new Error('Missing batch result'))
      }
    }
    const job = ++id
    try {
      worker.postMessage({ id: job, dbName, storeName, entries })
    } catch (error) {
      // Only a synchronous clone failure proves that nothing was dispatched.
      if (error instanceof DOMException && error.name === 'DataCloneError')
        return setManySettled(entries, store)
      throw error
    }
    return new Promise((resolve, reject) => pending.set(job, { resolve, reject }))
  }
  return { store, write, close }
}
