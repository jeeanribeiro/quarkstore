import type { Database, Store } from './index.js'
import { inOrder } from './internal.js'
type AnyStore = Store<any, string, string, boolean>
export type Source = {
  database: string
  store: string
  driver?: 'indexeddb' | 'dexie' | 'localforage' | 'idb-keyval'
}
export type Checkpoint = { after?: IDBValidKey; count: number; complete: boolean }
type Options<T> = {
  map: (value: any, key: IDBValidKey) => T
  chunkSize?: number
  signal?: AbortSignal
  dryRun?: boolean
  resume?: boolean
  onProgress?: (state: Checkpoint) => void
}
async function connect(name: string) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(name)
    req.onupgradeneeded = () => req.transaction!.abort()
    req.onerror = () => reject(req.error)
    req.onsuccess = () => resolve(req.result)
  })
}
export async function discover(name?: string) {
  const list = name ? [{ name }] : await indexedDB.databases()
  const result: Source[] = []
  for (const item of list) {
    if (!item.name) continue
    const db = await connect(item.name)
    for (const store of Array.from(db.objectStoreNames))
      if (store !== '$quark') result.push({ database: db.name, store })
    db.close()
  }
  return result
}
function block(db: IDBDatabase, name: string, after: IDBValidKey | undefined, size: number) {
  const store = db.transaction(name).objectStore(name)
  const range = after === undefined ? undefined : IDBKeyRange.lowerBound(after, true)
  return new Promise<[IDBValidKey, any][]>((resolve, reject) => {
    const keys = store.getAllKeys(range, size),
      values = store.getAll(range, size)
    store.transaction.onabort = () => reject(store.transaction.error)
    values.onsuccess = () => resolve(keys.result.map((k, i) => [k, values.result[i]]))
  })
}
function chunkSize(n = 100) {
  if (!Number.isSafeInteger(n) || n < 1 || n > 10000) throw RangeError('Expected 1 to 10000 rows')
  return n
}
export async function importStore<T extends object>(
  source: Source,
  target: AnyStore,
  options: Options<T>,
) {
  const { map, signal, dryRun, resume, onProgress } = options,
    size = chunkSize(options.chunkSize)
  if (target.db.name === source.database) throw Error('Use a separate destination')
  const id = ['import', source.database, source.store, target.name]
  let state: Checkpoint = (resume && !dryRun && (await target.db.metadata<Checkpoint>(id))) || {
    count: 0,
    complete: false,
  }
  if (!dryRun && !state.count && (await target.count())) throw Error('Destination must be empty')
  const db = await connect(source.database)
  try {
    while (!state.complete) {
      signal?.throwIfAborted()
      const batch = await block(db, source.store, state.after, size)
      const rows = batch.map(([k, v]) => map(v, k))
      const next = {
        count: state.count + rows.length,
        after: batch.at(-1)?.[0] ?? state.after,
        complete: rows.length < size,
      }
      signal?.throwIfAborted()
      if (!dryRun) {
        await target.db.run(
          [target.name],
          [
            (tx, done, emit, fail) => {
              const store = tx.objectStore(target.name)
              inOrder(store, rows, (i) => store.add(rows[i]), fail)
              tx.objectStore('$quark').put(next, id)
              if (rows.length) emit({ table: target.name })
              done()
            },
          ],
        )
      }
      state = next
      onProgress?.({ ...state })
    }
    if (!dryRun) {
      let after: IDBValidKey | undefined,
        verified = 0
      while (true) {
        signal?.throwIfAborted()
        const batch = await block(db, source.store, after, size)
        const rows = batch.map(([k, v]) => map(v, k) as any)
        const saved = await target.getMany(rows.map((row) => row[target.definition.key]))
        for (let i = 0; i < rows.length; i++)
          if (JSON.stringify(await encode(rows[i])) !== JSON.stringify(await encode(saved[i])))
            throw Error('Verification failed at row ' + (verified + i))
        verified += rows.length
        if (batch.length < size) break
        after = batch.at(-1)![0]
      }
      if (verified !== state.count || verified !== (await target.count()))
        throw Error('Row count changed')
    }
    return { ...state, verified: !dryRun }
  } finally {
    db.close()
  }
}
function base64(bytes: Uint8Array) {
  let s = ''
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(s)
}
// Only the bytes of a blob have to be waited for. Encode everything around them in one pass.
async function encode(value: unknown): Promise<any> {
  const blobs: Promise<void>[] = []
  const unsupported = (v: object): never => {
    throw Error('Unsupported export type ' + (v.constructor?.name ?? 'object'))
  }
  function visit(v: any): any {
    if (v === undefined) return ['undefined']
    if (typeof v === 'bigint') return ['bigint', String(v)]
    // JSON has no infinities or NaN and drops the sign of a negative zero.
    if (typeof v === 'number') {
      if (Object.is(v, -0)) return ['number', '-0']
      return Number.isFinite(v) ? v : ['number', String(v)]
    }
    if (v === null || typeof v !== 'object') return v
    if (v instanceof Date) return ['date', Number.isNaN(+v) ? 'NaN' : v.toISOString()]
    if (v instanceof RegExp) return ['regexp', v.source, v.flags]
    if (v instanceof Blob) {
      const file = typeof File !== 'undefined' && v instanceof File ? [v.name, v.lastModified] : []
      const result = ['blob', '', v.type, ...file]
      blobs.push(
        v.arrayBuffer().then((buffer) => {
          result[1] = base64(new Uint8Array(buffer))
        }),
      )
      return result
    }
    if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) {
      const type = v.constructor.name
      // Never write a view that restore cannot read back.
      if (!binary(type)) unsupported(v)
      return [
        'bytes',
        base64(
          v instanceof ArrayBuffer
            ? new Uint8Array(v)
            : new Uint8Array(v.buffer, v.byteOffset, v.byteLength),
        ),
        type,
      ]
    }
    if (Array.isArray(v)) {
      const keys = Object.keys(v)
      // Indexes come first. A hole or a named property shows in the count or in the last key.
      return keys.length === v.length && (!v.length || keys.at(-1) === String(v.length - 1))
        ? ['array', v.map(visit)]
        : ['sparse', v.length, keys.map((k) => [k, visit((v as any)[k])])]
    }
    if (v instanceof Map || v instanceof Set) return [v instanceof Map ? 'map' : 'set', visit([...v])]
    const proto = Object.getPrototypeOf(v)
    if (proto && proto !== Object.prototype) unsupported(v)
    return ['object', Object.entries(v).map(([k, x]) => [k, visit(x)])]
  }
  const result = visit(value)
  await Promise.all(blobs)
  return result
}
function binary(type: string) {
  return [
    ArrayBuffer,
    Uint8Array,
    Uint8ClampedArray,
    Int8Array,
    Uint16Array,
    Int16Array,
    Uint32Array,
    Int32Array,
    BigUint64Array,
    BigInt64Array,
    (globalThis as { Float16Array?: Float32ArrayConstructor }).Float16Array,
    Float32Array,
    Float64Array,
    DataView,
  ].find((c) => c?.name === type) as (new (b: ArrayBuffer) => ArrayBufferView) | undefined
}
function decode(v: any): any {
  if (!Array.isArray(v)) return v
  const [tag, data, type, name, lastModified] = v
  switch (tag) {
    case 'undefined':
      return undefined
    case 'number':
      return Number(data)
    case 'bigint':
      return BigInt(data)
    case 'date':
      return new Date(data)
    case 'object':
      return Object.fromEntries(data.map(([k, x]: any) => [k, decode(x)]))
    case 'array':
      return data.map(decode)
    case 'sparse': {
      const result: any[] = Array(data)
      for (const [k, x] of type) result[k] = decode(x)
      return result
    }
    case 'regexp':
      return new RegExp(data, type)
    case 'map':
      return new Map(decode(data))
    case 'set':
      return new Set(decode(data))
    case 'bytes':
    case 'blob': {
      const buffer = Uint8Array.from(atob(data), (c) => c.charCodeAt(0)).buffer
      if (tag === 'blob')
        return name === undefined
          ? new Blob([buffer], { type })
          : new File([buffer], name, { type, lastModified })
      if (type === 'ArrayBuffer') return buffer
      const view = binary(type)
      if (view) return new view(buffer)
    }
  }
  throw Error('Invalid backup value')
}
export interface BlockCodec {
  encode(bytes: Uint8Array): Uint8Array | Promise<Uint8Array>
  decode(bytes: Uint8Array): Uint8Array | Promise<Uint8Array>
}
export async function* backup(
  db: Database,
  options: { chunkSize?: number; codec?: BlockCodec; signal?: AbortSignal } = {},
) {
  const size = chunkSize(options.chunkSize)
  let sequence = 0
  async function* frame(record: object) {
    const bytes = new TextEncoder().encode(
      JSON.stringify({
        format: 'quark/1',
        version: db.options.version,
        sequence: sequence++,
        ...record,
      }),
    )
    yield options.codec ? await options.codec.encode(bytes) : bytes
  }
  for (const name of Object.keys(db.options.tables)) {
    const query = (db as any)[name].limit(size)
    let cursor
    do {
      options.signal?.throwIfAborted()
      const page: { rows: any[]; cursor?: unknown } = await query.page(cursor)
      const rows = await encode(page.rows).catch(async (cause) => {
        // A single value stops the export. Name its row.
        const key = db.options.tables[name].key
        for (const row of page.rows)
          await encode(row).catch(({ message }) => {
            throw Error(name + ' ' + String(row[key]) + ': ' + message, { cause })
          })
        throw cause
      })
      yield* frame({ name, rows })
      cursor = page.cursor
    } while (cursor)
  }
  yield* frame({ end: true })
}
export async function restore(
  db: Database,
  frames: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  codec?: BlockCodec,
) {
  for (const name of Object.keys(db.options.tables))
    if (await (db as any)[name].count()) throw Error('Destination must be empty')
  let sequence = 0,
    end = false
  for await (const raw of frames) {
    const frame = JSON.parse(new TextDecoder().decode(codec ? await codec.decode(raw) : raw))
    if (
      end ||
      frame.sequence !== sequence++ ||
      frame.format !== 'quark/1' ||
      frame.version !== db.options.version
    )
      throw Error('Invalid backup sequence or version')
    if (frame.end === true) {
      end = true
      continue
    }
    if (!Object.hasOwn(db.options.tables, frame.name)) throw Error('Unknown backup table')
    const rows = decode(frame.rows)
    await db.transaction([frame.name], (tx) => {
      for (const row of rows) tx[frame.name].add(row)
    })
  }
  if (!end) throw Error('Incomplete backup')
}
