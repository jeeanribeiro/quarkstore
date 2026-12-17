import type { Database, Change } from '@quarkstore/db'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
export type Document = Record<string, any> | null
export type Remote = { table: string; key: string | number; revision: number; value: Document }
export type Operation = Remote & { id: string }
export type Conflict = { base: Document; local: Document; remote: Remote; fields: string[] }
export type Status = {
  state: 'idle' | 'offline' | 'syncing' | 'error' | 'ready'
  pending: number
  conflicts: number
  retries: number
  sent: number
  received: number
  error?: unknown
}
type Options<N extends string> = {
  endpoint: string
  workspace: string
  userId?: string
  token: () => Promise<string> | string
  tables: readonly N[]
  automatic?: boolean
  events?: boolean
  batchSize?: number
  interval?: number
  fetch?: typeof fetch
}
export type Attachment = { $attachment: string; size: number; encoding: 'raw' | 'quark/1' }
type Codec = {
  encode(bytes: Uint8Array): Uint8Array | Promise<Uint8Array>
  decode(bytes: Uint8Array): Uint8Array | Promise<Uint8Array>
}
const hash = (bytes: Uint8Array) => bytesToHex(sha256(bytes))
const uid = () => bytesToHex(crypto.getRandomValues(new Uint8Array(16)))
function same(x: any, y: any): boolean {
  if (x === y) return true
  if (
    !x ||
    !y ||
    typeof x !== 'object' ||
    typeof y !== 'object' ||
    Array.isArray(x) !== Array.isArray(y)
  )
    return false
  const keys = Object.keys(x)
  return (
    keys.length === Object.keys(y).length && keys.every((k) => Object.hasOwn(y, k) && same(x[k], y[k]))
  )
}
function valid(value: any) {
  if (
    !same(
      value,
      JSON.parse(
        JSON.stringify(value, (_, v) => {
          if (
            v &&
            typeof v === 'object' &&
            !Array.isArray(v) &&
            Object.getPrototypeOf(v) !== Object.prototype
          )
            throw Error('Expected JSON documents')
          return v
        }),
      ),
    )
  )
    throw Error('Expected JSON documents')
}
export function merge(base: Document, local: Document, remote: Document) {
  const fields: string[] = []
  function combine(b: any, l: any, r: any, path: string): any {
    if (same(l, r) || same(b, r)) return l
    if (same(b, l)) return r
    if (
      [l, r].every(
        (x) => x && typeof x === 'object' && !Array.isArray(x) && !Object.hasOwn(x, '$attachment'),
      ) &&
      (b === null ||
        b === undefined ||
        (typeof b === 'object' && !Array.isArray(b) && !Object.hasOwn(b, '$attachment')))
    ) {
      const keys = new Set([...Object.keys(l), ...Object.keys(r), ...Object.keys(b ?? {})])
      return Object.fromEntries(
        Array.from(keys, (k) => [k, combine(b?.[k], l[k], r[k], path ? path + '.' + k : k)]).filter(
          (entry) => entry[1] !== undefined,
        ),
      )
    }
    fields.push(path || '$')
    return l
  }
  const value: Document = combine(base, local, remote, '')
  return { value, fields }
}
const active = new WeakSet<Database>()
export function createSync<S extends Database>(
  db: S,
  options: Options<keyof S['options']['tables'] & string>,
) {
  const { workspace, userId = '', endpoint, automatic = true, tables } = options
  if (
    !workspace ||
    !tables.length ||
    tables.some((t) => !Object.hasOwn(db.options.tables, t)) ||
    active.has(db)
  )
    throw Error('Invalid or duplicate sync configuration')
  const binding = JSON.stringify([endpoint, workspace, userId, [...tables].sort()])
  const batchSize = options.batchSize ?? 32
  if (!Number.isInteger(batchSize) || batchSize < 1) throw Error('Invalid batch size')
  const meta = '$quark',
    out = 'pending',
    base = 'base',
    issue = 'conflict'
  let status: Status = { state: 'idle', pending: 0, conflicts: 0, retries: 0, sent: 0, received: 0 }
  const listeners = new Set<(status: Status) => void>()
  const update = (patch: Partial<Status>) => {
    status = { ...status, ...patch }
    for (const fn of listeners) fn(status)
    db.report(
      'sync',
      status.state +
        ' / ' +
        status.pending +
        ' pending / ' +
        status.conflicts +
        ' conflicts / ' +
        status.retries +
        ' retries',
    )
  }
  const key = (type: string, r: Pick<Remote, 'table' | 'key'>) => [type, r.table, r.key]
  function bind(store: IDBObjectStore, fail: (e: unknown) => void) {
    const r = store.get('binding')
    r.onsuccess = () => {
      if (r.result === undefined) store.put(binding, 'binding')
      else if (r.result !== binding) fail(Error('Use a separate database for each user and workspace'))
    }
  }
  function hook(tx: IDBTransaction, c: Change, fail: (e: unknown) => void) {
    if (!tables.includes(c.table)) return
    if (typeof c.key !== 'string' && typeof c.key !== 'number')
      throw Error('Use string or number keys and bulkDelete instead of clear')
    const store = tx.objectStore(meta)
    bind(store, fail)
    const intent = { id: uid(), table: c.table, key: c.key, value: c.deleted ? null : c.value }
    valid(intent)
    store.put(intent, key(out, intent))
    store.delete(key(issue, intent))
  }
  db.hooks.add(hook)
  active.add(db)
  const range = (type: string) => IDBKeyRange.bound([type], [type, []])
  function list<T>(type: string, max?: number) {
    return db.read<T[]>(meta, (s, done) => {
      const req = s.getAll(range(type), max)
      req.onsuccess = () => done(req.result)
    })
  }
  const conflicts = () => list<Conflict>(issue)
  async function stats() {
    const size = (type: string) =>
      db.read<number>(meta, (s, done) => {
        const req = s.count(range(type))
        req.onsuccess = () => done(req.result)
      })
    update({ pending: await size(out), conflicts: await size(issue) })
    return status
  }
  let running = false,
    disposed = false,
    timer: ReturnType<typeof setTimeout> | undefined,
    inflight: Promise<void> | undefined,
    dirty = false
  let controller = new AbortController()
  async function send(action: string, body: any = {}, signal?: AbortSignal) {
    const token = await options.token()
    const request = () =>
      (options.fetch ?? fetch)(
        endpoint.replace(/\/$/, '') + '/v1?' + new URLSearchParams({ workspace, action }),
        {
          method: 'POST',
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: signal ?? controller.signal,
        },
      )
    const response = await request().catch((error) => {
      if (
        error instanceof TypeError &&
        !controller.signal.aborted &&
        !signal?.aborted &&
        ['session', 'stat', 'pull', 'download'].includes(action)
      )
        return request()
      throw error
    })
    if (!response.ok) throw Error('Sync ' + action + ' failed (' + response.status + ')')
    return response
  }
  async function call(action: string, body?: any, signal?: AbortSignal) {
    return (await send(action, body, signal)).json() as Promise<any>
  }
  function apply(remote: Remote, receipt?: Operation) {
    if (!tables.includes(remote.table)) return Promise.resolve()
    const { table, key: pk, value, revision } = remote,
      field = db.options.tables[table].key
    if (value !== null && value[field] !== pk) throw Error('Remote primary key mismatch')
    return db.run<void>(
      [table],
      [
        (tx, done, emit, fail) => {
          const s = tx.objectStore(meta),
            store = tx.objectStore(table)
          const previous = s.get(key(base, remote)),
            queued = s.get(key(out, remote)),
            conflicted = s.get(key(issue, remote))
          conflicted.onsuccess = () => {
            try {
              const known: Remote | undefined = previous.result
              if (known && known.revision >= revision) {
                done()
                return
              }
              const pending: Operation | undefined = queued.result
              const conflict: Conflict | undefined = conflicted.result
              const prior = conflict ? conflict.base : (known?.value ?? null)
              const local = pending ? pending.value : conflict?.local
              s.put(remote, key(base, remote))
              if (receipt) {
                if (pending?.id === receipt.id) s.delete(key(out, remote))
                done()
                return
              }
              const result = local === undefined ? { value, fields: [] } : merge(prior, local, value)
              s.delete(key(out, remote))
              if (result.fields.length) {
                s.put({ base: prior, local, remote, fields: result.fields }, key(issue, remote))
              } else {
                s.delete(key(issue, remote))
                if (!same(result.value, value))
                  s.put({ id: uid(), table, key: pk, value: result.value }, key(out, remote))
                if (result.value === null) store.delete(pk)
                else store.put(result.value)
                emit({ table, key: pk, value: result.value, deleted: result.value === null })
              }
              done()
            } catch (e) {
              fail(e)
            }
          }
        },
      ],
      true,
    )
  }
  async function cycle() {
    await db.run(
      [],
      [
        (tx, next, _, fail) => {
          bind(tx.objectStore(meta), fail)
          next()
        },
      ],
    )
    const user = await call('session')
    if (userId && user.id !== userId) throw Error('Authenticated user mismatch')
    await db.run(
      [],
      [
        (tx, next, _, fail) => {
          const s = tx.objectStore(meta),
            req = s.get('principal')
          req.onsuccess = () => {
            if (req.result !== undefined && req.result !== user.id) {
              fail(Error('Authenticated user mismatch'))
              return
            }
            s.put(user.id, 'principal')
            next()
          }
        },
      ],
    )
    for (;;) {
      const pending = await list<Operation>(out, batchSize)
      if (!pending.length) break
      const operations = await Promise.all(
        pending.map(async (op) => ({
          ...op,
          revision: (await db.metadata<Remote>(key(base, op)))?.revision ?? 0,
        })),
      )
      const { results } = await call('push', { operations })
      if (results.length !== operations.length) throw Error('Incomplete receipts')
      for (let i = 0; i < results.length; i++) {
        const r = results[i],
          op = operations[i]
        if (op.id !== r.id || r.remote.key !== op.key || r.remote.table !== op.table)
          throw Error('Invalid receipt')
        await apply(r.remote, r.conflict ? undefined : op)
      }
      update({ sent: status.sent + results.length })
    }
    let cursor = (await db.metadata<number>('cursor')) ?? 0,
      snapshot = false
    for (;;) {
      const page = await call('pull', { cursor, snapshot })
      if (page.expired) {
        cursor = 0
        snapshot = true
        continue
      }
      for (const change of page.changes) await apply(change)
      cursor = page.cursor
      if (!snapshot || !page.more)
        await db.run(
          [],
          [
            (tx, done) => {
              tx.objectStore(meta).put(cursor, 'cursor')
              done()
            },
          ],
        )
      update({ received: status.received + page.changes.length })
      if (!page.more) break
    }
  }
  function schedule(delay = 40) {
    if (!running || !automatic) return
    clearTimeout(timer)
    timer = setTimeout(() => void flush().catch(() => {}), delay)
  }
  function flush(): Promise<void> {
    if (disposed) return Promise.reject(Error('Sync disposed'))
    if (inflight) {
      dirty = true
      return inflight
    }
    const lock = globalThis.navigator?.locks
    const task = async () => {
      update({ state: 'syncing', error: undefined })
      try {
        do {
          dirty = false
          await cycle()
          await stats()
        } while (dirty)
        update({ state: 'ready', retries: 0 })
      } catch (error) {
        await stats().catch(() => {})
        update({
          state: globalThis.navigator?.onLine === false ? 'offline' : 'error',
          error,
          retries: status.retries + 1,
        })
        throw error
      } finally {
        inflight = undefined
        schedule(
          status.retries ? Math.min(60000, 500 * 2 ** status.retries) : (options.interval ?? 30000),
        )
      }
    }
    inflight = lock ? Promise.resolve(lock.request('quark:' + db.name, task)).then(() => {}) : task()
    return inflight
  }
  async function events(signal: AbortSignal) {
    while (!signal.aborted) {
      try {
        const reader = (await send('events', {}, signal)).body?.getReader()
        if (!reader) return
        for (;;) {
          const part = await reader.read()
          if (part.done) break
          if (new TextDecoder().decode(part.value).includes('data:')) schedule()
        }
      } catch {
        if (signal.aborted) return
      }
      if (!signal.aborted) await new Promise((resolve) => setTimeout(resolve, 2000))
    }
  }
  const online = () => schedule(0)
  const unobserve = db.observe((e) => {
    if (!e.changes.some((c) => tables.includes(c.table))) return
    void stats().catch(() => {})
    schedule()
  })
  function stop() {
    running = false
    clearTimeout(timer)
    controller.abort()
    controller = new AbortController()
    globalThis.removeEventListener?.('online', online)
    update({ state: 'idle' })
  }
  async function upload(data: Uint8Array, codec?: Codec, signal?: AbortSignal): Promise<Attachment> {
    const bytes = codec ? await codec.encode(data) : data,
      h = hash(bytes)
    let result = await call('stat', { hash: h }, signal)
    while (!result.complete) {
      const offset = result.offset,
        end = Math.min(offset + 65536, bytes.length)
      let text = ''
      for (let i = offset; i < end; i += 8192)
        text += String.fromCharCode(...bytes.subarray(i, Math.min(end, i + 8192)))
      result = await call(
        'upload',
        { hash: h, offset, end: end === bytes.length, data: btoa(text) },
        signal,
      )
    }
    return { $attachment: h, size: data.length, encoding: codec ? 'quark/1' : 'raw' }
  }
  async function download(ref: Attachment, codec?: Codec, signal?: AbortSignal) {
    let offset = 0,
      bytes: Uint8Array | undefined
    do {
      const { data, size } = await call('download', { hash: ref.$attachment, offset }, signal)
      if (
        !Number.isSafeInteger(size) ||
        size < 0 ||
        size > 64 * 1024 ** 2 ||
        (bytes && size !== bytes.length)
      )
        throw Error('Invalid attachment size')
      bytes ??= new Uint8Array(size)
      const chunk = Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
      if (!chunk.length && offset < size) throw Error('Truncated attachment')
      if (chunk.length > size - offset) throw Error('Invalid attachment size')
      bytes.set(chunk, offset)
      offset += chunk.length
    } while (offset < bytes.length)
    if (hash(bytes) !== ref.$attachment) throw Error('Corrupt attachment')
    const result = ref.encoding === 'raw' ? bytes : await codec?.decode(bytes)
    if (!result || result.length !== ref.size) throw Error('Missing codec or invalid size')
    return result
  }
  return {
    async start() {
      if (!running) {
        running = true
        if (automatic) {
          globalThis.addEventListener?.('online', online)
          if (options.events !== false) void events(controller.signal)
        }
      }
      return flush()
    },
    flush,
    stop,
    stats,
    conflicts,
    upload,
    download,
    dispose() {
      disposed = true
      stop()
      unobserve()
      db.hooks.delete(hook)
      active.delete(db)
    },
    getStatus: () => status,
    subscribe(fn: (state: Status) => void) {
      listeners.add(fn)
      fn(status)
      return () => {
        listeners.delete(fn)
      }
    },
    async resolve(conflict: Conflict, choice: 'local' | 'remote' | Document) {
      const { remote } = conflict
      const value = choice === 'local' ? conflict.local : choice === 'remote' ? remote.value : choice
      if (value !== null && value[db.options.tables[remote.table].key] !== remote.key)
        throw Error('Primary key mismatch')
      valid(value)
      await db.run(
        [remote.table],
        [
          (tx, next, emit, fail) => {
            const s = tx.objectStore(meta),
              store = tx.objectStore(remote.table)
            const req = s.get(key(issue, remote))
            req.onsuccess = () => {
              try {
                if (req.result?.remote.revision !== remote.revision) throw Error('Stale conflict')
                s.delete(key(issue, remote))
                if (value === null) store.delete(remote.key)
                else store.put(value)
                emit({ table: remote.table, key: remote.key, value, deleted: value === null })
                next()
              } catch (e) {
                fail(e)
              }
            }
          },
        ],
        choice === 'remote',
      )
      await stats()
    },
  }
}
