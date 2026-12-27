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

// WebKit stores the Blobs of a value before it sends the request, and in a private window it
// refuses them. With another request on its way the transaction then never ends, and the store
// stays blocked until the page is loaded again. Workers are not affected.
function holdsBlob(value: any) {
  const seen = new Set([value])
  for (const item of seen) {
    if (item instanceof Blob) return true
    if (item && typeof item === 'object' && !ArrayBuffer.isView(item))
      for (const part of item instanceof Map || item instanceof Set ? item : Object.values(item))
        if (part && typeof part === 'object') seen.add(part)
  }
  return false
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
        const guard = globalThis.navigator?.vendor?.startsWith('Apple')
        let next = 0
        // `alone` means that no other request is on its way. A value with a Blob waits for that.
        // The browser itself holds back whatever follows a Blob. Nothing commits early, because
        // Firefox would keep the rest of a committed batch when one record fails.
        const send = (alone: boolean) => {
          try {
            while (next < pairs.length) {
              const [key, value] = pairs[next]
              const file = !!guard && holdsBlob(value)
              if (file && !alone) {
                store.getKey(0).onsuccess = () => send(true)
                return
              }
              const request = store.put(value, key)
              alone = file
              if (++next < pairs.length && serial) {
                request.onsuccess = () => send(true)
                return
              }
            }
          } catch (error) {
            failure = error
            retry = error instanceof DOMException && error.name === 'DataCloneError'
            try {
              tx.abort()
            } catch {
              reject(error)
            }
          }
        }
        send(true)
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
  const index = ids.length >= 16 && owned.has(use) && positions(ids)
  if (!index) return getMany<T>(ids, use)
  const sorted = Array.from(index.keys()).sort()
  const range = IDBKeyRange.bound(sorted[0], sorted[sorted.length - 1])
  return use('readonly', async (store) => {
    const found = await promisifyRequest(store.getAllKeys(range, ids.length + 1))
    if (found.length !== ids.length || found.some((k, i) => k !== sorted[i]))
      return Promise.all(ids.map((k) => promisifyRequest<T>(store.get(k))))
    const values = await promisifyRequest<T[]>(store.getAll(range, ids.length))
    const result = new Array<T>(ids.length)
    sorted.forEach((key, i) => {
      result[index.get(key)!] = values[i]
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
