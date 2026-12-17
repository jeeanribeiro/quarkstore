import type { Database, Change } from '@quarkstore/db'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
export type Document = Record<string, any> | null
export type Remote = { table: string; key: string | number; revision: number; value: Document }
export type Operation = Remote & { id: string }
export type Conflict = {
  base: Document
  local: Document
  remote: Remote
  fields: string[]
  history?: string
}
// A restored server may have lost this row. Its versions up to `shared` are older than the local one.
type Known = Remote & { shared?: number }
type Session = {
  id: string
  role?: string
  revision?: number
  histories?: { id: string; revision: number }[]
}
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
  // A transaction holds an exclusive write lock on the metadata store.
  const checked = new WeakSet<IDBTransaction>()
  function hook(tx: IDBTransaction, c: Change, fail: (e: unknown) => void) {
    if (!tables.includes(c.table)) return
    if (typeof c.key !== 'string' && typeof c.key !== 'number')
      throw Error('Use string or number keys and bulkDelete instead of clear')
    const store = tx.objectStore(meta)
    if (!checked.has(tx)) {
      bind(store, fail)
      checked.add(tx)
    }
    const intent = { id: uid(), table: c.table, key: c.key, value: c.deleted ? null : c.value }
    valid(intent)
    store.put(intent, key(out, intent))
    // An edit does not settle an open conflict. Hold the row back and keep the conflict current
    // until resolve() picks a version. Otherwise the edit would overwrite the remote one unseen.
    const open = store.get(key(issue, intent))
    open.onsuccess = () => {
      const conflict: Conflict | undefined = open.result
      if (!conflict) return
      const { fields } = merge(conflict.base, intent.value, conflict.remote.value)
      store.put(
        { ...conflict, local: intent.value, fields: fields.length ? fields : conflict.fields },
        key(issue, intent),
      )
      store.delete(key(out, intent))
    }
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
    const { ok, status } = response
    if (!ok) throw Object.assign(Error('Sync ' + action + ' failed (' + status + ')'), { status })
    return response
  }
  async function call(action: string, body?: any, signal?: AbortSignal) {
    return (await send(action, body, signal)).json() as Promise<any>
  }
  // Successful pushes only change metadata. Confirm the batch in one transaction,
  // retaining newer local edits and any newer base received by another tab.
  function confirm(receipts: { id: string; remote: Remote }[]) {
    return db.run<void>(
      [],
      [
        (tx, done) => {
          const store = tx.objectStore(meta)
          for (const { id, remote } of receipts) {
            const previous = store.get(key(base, remote))
            const queued = store.get(key(out, remote))
            queued.onsuccess = () => {
              if (queued.result?.id === id) store.delete(key(out, remote))
              if (!previous.result || previous.result.revision < remote.revision)
                store.put(remote, key(base, remote))
            }
          }
          done()
        },
      ],
    )
  }
  // `lost` means that the server no longer has the revision a pushed edit was based on.
  function apply(remote: Remote, history?: string, lost = false) {
    if (!tables.includes(remote.table)) return Promise.resolve()
    const { table, key: pk, value, revision } = remote,
      { key: field, indexes } = db.options.tables[table]
    if (value !== null && value[field] !== pk) throw Error('Remote primary key mismatch')
    const unique = new Set<string>()
    for (const index of indexes) if (index.unique) for (const name of index.fields) unique.add(name)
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
              const known: Known | undefined = previous.result
              const pending: Operation | undefined = queued.result
              const conflict: Conflict | undefined = conflicted.result
              // A version from before the local one has nothing to add to it.
              const older = lost || revision <= (known?.shared ?? -1)
              if (older ? conflict : known && known.revision >= revision) {
                done()
                return
              }
              const prior = older ? value : conflict ? conflict.base : (known?.value ?? null)
              const local = pending ? pending.value : conflict?.local
              s.put(remote, key(base, remote))
              // After a fork there is no common document to merge against. A missing base
              // must not be mistaken for a deliberate deletion on either side.
              const deleted = local !== undefined && (local === null) !== (value === null)
              const result =
                local === undefined
                  ? { value, fields: [] }
                  : deleted && !older && (known?.shared !== undefined || conflict?.fields.includes('$'))
                    ? { value: local, fields: ['$'] }
                    : merge(prior, local, value)
              s.delete(key(out, remote))
              if (result.fields.length) {
                s.put(
                  { base: prior, local, remote, fields: result.fields, history },
                  key(issue, remote),
                )
                done()
                return
              }
              s.delete(key(issue, remote))
              if (!same(result.value, value))
                s.put({ id: uid(), table, key: pk, value: result.value }, key(out, remote))
              const write = result.value === null ? store.delete(pk) : store.put(result.value)
              const finish = () => {
                emit({ table, key: pk, value: result.value, deleted: result.value === null })
                done()
              }
              if (!unique.size) {
                finish()
                return
              }
              write.onsuccess = finish
              write.onerror = (event) => {
                if (write.error?.name !== 'ConstraintError') return
                // Another local row holds this unique value. Failing here would stop every later
                // change as well. Leave both rows as they are and let the application decide.
                event.preventDefault()
                event.stopPropagation()
                s.delete(key(out, remote))
                s.put(
                  {
                    base: prior,
                    local: local === undefined ? prior : local,
                    remote,
                    history,
                    fields: Array.from(unique),
                  },
                  key(issue, remote),
                )
                done()
              }
            } catch (e) {
              fail(e)
            }
          }
        },
      ],
      true,
    )
  }
  // Check the account and the server's history before exchanging changes. After a restore the
  // server reuses revision numbers and lacks the newest rows. Queue those that this device has.
  function join({ id, role, revision = Infinity, histories = [] }: Session) {
    return db.run<void>(
      [],
      [
        (tx, next, _, fail) => {
          const s = tx.objectStore(meta),
            principal = s.get('principal'),
            history = s.get('history'),
            cursor = s.get('cursor')
          cursor.onsuccess = () => {
            if (principal.result !== undefined && principal.result !== id) {
              fail(Error('Authenticated user mismatch'))
              return
            }
            if (principal.result === undefined) s.put(id, 'principal')
            // Every entry after the known one is a restore. A device that has none yet started
            // with the first history.
            const at =
              history.result === undefined ? 0 : histories.findIndex((h) => h.id === history.result)
            let shared = Math.min(...histories.slice(at + 1).map((h) => h.revision))
            // Copying an old database file back leaves no entry. The cursor can still reveal it.
            if (shared === Infinity && cursor.result > revision) shared = 0
            const latest = histories.at(-1)?.id
            if (latest && latest !== history.result) s.put(latest, 'history')
            if (shared === Infinity) {
              next()
              return
            }
            s.put(Math.min(cursor.result ?? 0, shared), 'cursor')
            const rows = s.openCursor(range(base))
            rows.onsuccess = () => {
              const row = rows.result
              if (!row) {
                next()
                return
              }
              const known: Known = row.value
              if (Math.max(known.revision, known.shared ?? 0) > shared) {
                row.update({ ...known, value: null, revision: 0, shared })
                const queued = s.getKey(key(out, known)),
                  open = s.getKey(key(issue, known))
                open.onsuccess = () => {
                  if (!known.revision || role === 'reader' || queued.result || open.result) return
                  s.put(
                    { id: uid(), table: known.table, key: known.key, value: known.value },
                    key(out, known),
                  )
                }
              }
              row.continue()
            }
          }
        },
      ],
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
    const user: Session = await call('session')
    if (userId && user.id !== userId) throw Error('Authenticated user mismatch')
    await join(user)
    const history = user.histories?.at(-1)?.id
    const refused = new Map<string, unknown>()
    let size = batchSize
    for (;;) {
      const pending = (await list<Operation>(out, size + refused.size))
        .filter((op) => !refused.has(op.id))
        .slice(0, size)
      if (!pending.length) break
      const queue = await Promise.all(
        pending.map(async (op) => ({
          ...op,
          revision: (await db.metadata<Remote>(key(base, op)))?.revision ?? 0,
        })),
      )
      // Stay below the 1 MiB that common proxies accept. A larger document travels alone.
      let bytes = 0
      const end = queue.findIndex(
        (op) => (bytes += new TextEncoder().encode(JSON.stringify(op)).length) > 1e6,
      )
      const operations = end < 0 ? queue : queue.slice(0, end || 1)
      let results: any[]
      try {
        results = (await call('push', { operations, history })).results
      } catch (error) {
        // The server refuses a whole request for one document that is too large or refers to a
        // missing file. Narrow it down, set that document aside and let the others through.
        if (![409, 413].includes((error as any)?.status)) throw error
        if (operations.length > 1) size = operations.length >> 1
        else refused.set(operations[0].id, error)
        continue
      }
      size = Math.min(batchSize, size * 2)
      if (results.length !== operations.length) throw Error('Incomplete receipts')
      const accepted: { id: string; remote: Remote }[] = []
      for (let i = 0; i < results.length; i++) {
        const { id, conflict, remote } = results[i],
          op = operations[i]
        if (
          op.id !== id ||
          remote.key !== op.key ||
          remote.table !== op.table ||
          (conflict && remote.revision === op.revision)
        )
          throw Error('Invalid receipt')
        if (remote.value !== null && remote.value[db.options.tables[op.table].key] !== op.key)
          throw Error('Remote primary key mismatch')
        if (!conflict) accepted.push({ id, remote })
      }
      if (accepted.length) await confirm(accepted)
      for (let i = 0; i < results.length; i++) {
        const { conflict, remote } = results[i]
        if (conflict) await apply(remote, history, remote.revision < operations[i].revision)
      }
      update({ sent: status.sent + results.length })
    }
    let cursor = (await db.metadata<number>('cursor')) ?? 0,
      snapshot = false
    for (;;) {
      const page = await call('pull', { cursor, snapshot, history })
      if (page.expired) {
        cursor = 0
        snapshot = true
        continue
      }
      for (const change of page.changes) await apply(change, history)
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
    for (const error of refused.values()) throw error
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
            const stored = choice === 'remote' ? s.get(key(base, remote)) : undefined
            const req = s.get(key(issue, remote))
            req.onsuccess = () => {
              try {
                const current: Conflict | undefined = req.result
                // Revisions can repeat after a restore. Validate the snapshot, including
                // history and both values, in the transaction that commits the choice.
                if (
                  !current ||
                  current.history !== conflict.history ||
                  !same(current.remote, remote) ||
                  !same(current.local, conflict.local)
                )
                  throw Error('Stale conflict')
                s.delete(key(issue, remote))
                // The selected remote version may exist only in the retained conflict.
                if (stored && stored.result?.revision !== remote.revision)
                  s.put({ id: uid(), table: remote.table, key: remote.key, value }, key(out, remote))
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
