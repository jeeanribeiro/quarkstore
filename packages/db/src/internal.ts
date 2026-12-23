import type { Database } from './index.js'

// Helpers that the files of this package share. No entry point exports them.
// The public part of a query that summaries and relations read. A transaction scope hides the
// database from its types.
export type Rows<T> = {
  readonly name: string
  readonly settings: object
  matches(row: T): boolean
  toArray(signal?: AbortSignal): Promise<T[]>
}
export type Fail = (error: unknown) => void
// The rest of what they need. Query keeps these members out of its own types.
export type Internal = Rows<any> & {
  accepts(row: any): boolean
  readonly db: Database
  readonly definition: { key: string }
  readonly settings: { limit?: number; order?: string; equal?: Record<string, unknown> }
  compare(a: any, b: any): number
  explain(): { fields: string[]; sort: boolean; interval: { prefix: unknown[] } }
  where(equal: object): Internal
  limit(count: number): Internal
  filter(test: (row: any) => unknown): Internal
  with(settings: object): Internal
  gather<R>(
    tables: readonly string[],
    command: (
      tx: IDBTransaction,
      next: (value: R) => void,
      emit: unknown,
      fail: Fail,
      serial: boolean,
    ) => void,
  ): Promise<R>
  select(
    store: IDBObjectStore,
    done: (value: { rows: any[]; total: number; cursor?: any }) => void,
    fail: Fail,
    options: {
      signal?: AbortSignal
      each?: (row: any) => unknown
      count?: boolean
      page?: boolean
      cursor?: any
    },
  ): void
}
export const meta = '$quark'
// Strings and numbers compare here as in IndexedDB. The native call is for other keys, and for NaN,
// which it rejects.
export function cmp(a: IDBValidKey, b: IDBValidKey) {
  if (typeof a === typeof b && (typeof a === 'string' || typeof a === 'number')) {
    if (a < b) return -1
    if (a > b) return 1
    if (a === b) return 0
  }
  return indexedDB.cmp(a, b)
}
export function valid(key: unknown): key is IDBValidKey {
  if (key == null) return false
  try {
    return (
      typeof key === 'string' ||
      (typeof key === 'number' ? !Number.isNaN(key) : !cmp(key as Date, key as Date))
    )
  } catch {
    return false
  }
}
// Equal keys are the same value, also as separate dates, arrays or buffers.
export const same = (a: unknown, b: unknown) =>
  a === b ||
  Object.is(a, b) ||
  (typeof a === 'object' && typeof b === 'object' && valid(a) && valid(b) && !cmp(a, b))
// Text that only equal values share, so that a Map can hold rows by key and groups by any value.
export function identify(value: unknown): string {
  if (typeof value === 'string') return '"' + value
  if (value instanceof Date) return 'D' + +value
  if (Array.isArray(value)) return JSON.stringify(value.map(identify))
  if (value instanceof ArrayBuffer) return 'B' + new Uint8Array(value)
  if (ArrayBuffer.isView(value))
    return 'B' + new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  if (value && typeof value === 'object') return 'O' + identify(Object.entries(value))
  return typeof value + String(value)
}
export function synchronous(value: any) {
  if (value?.then) {
    Promise.resolve(value).catch(() => {})
    throw TypeError('Use a synchronous callback. Await nothing inside it')
  }
}
export function storeOf(tx: IDBTransaction, table: string) {
  try {
    return tx.objectStore(table)
  } catch (error) {
    if ((error as DOMException)?.name !== 'NotFoundError') throw error
    throw Error('Add ' + table + ' to the tables of this transaction')
  }
}
// Tells the revision of a snapshot to those who follow it. The commits up to it are part of the
// snapshot. A query that matches nothing ends before the revision arrives.
export function revisionOf(tx: IDBTransaction, fail: Fail, follow: boolean | undefined) {
  if (!follow) return (then: (revision: number) => void) => then(0)
  const request: IDBRequest<number | undefined> = tx.objectStore(meta).get('revision')
  return (then: (revision: number) => void) => {
    const read = guard(fail, () => then(request.result ?? 0))
    if (request.readyState === 'done') read()
    else request.onsuccess = read
  }
}
// An exception inside a native event would end the transaction without saying why.
export const guard =
  <A extends unknown[]>(fail: Fail, work: (...args: A) => void) =>
  (...args: A) => {
    try {
      work(...args)
    } catch (error) {
      fail(error)
    }
  }
