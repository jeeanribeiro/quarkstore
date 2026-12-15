import { getMany, set } from './index.js'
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
        tx.oncomplete = () => resolve(true)
        tx.onabort = () => {
          if (retry && !tx.error) resolve(false)
          else reject(failure ?? tx.error ?? new DOMException('', 'AbortError'))
        }
        try {
          for (const [key, value] of pairs) store.put(value, key)
        } catch (error) {
          failure = error
          retry = error instanceof DOMException && error.name === 'DataCloneError'
          tx.abort()
          return
        }
        tx.commit?.()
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
