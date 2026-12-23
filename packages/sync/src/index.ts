import type { Database, Change } from '@quarkstore/db'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@noble/hashes/utils'
import { visible as readable, type Access } from './rules.js'
export type Document = Record<string, any> | null
export type Remote = { table: string; key: string | number; revision: number; value: Document }
export type Operation = Remote & { id: string }
export type Conflict = {
  base: Document
  alternative?: Document
  local: Document
  remote: Remote
  fields: string[]
  history?: string
  // Why the server did not accept the local version. Editing the row again sends it again.
  refused?: string
}
type Attempt = { revision: number; compactReceipts?: boolean }
// A restored server may have lost this row. Its versions up to `shared` are older than the local one.
// Store the first known server revision beside the operation so neither the pending edit
// nor the operation on the wire changes shape.
type Known = Remote & { shared?: number; sent?: Operation; sentAt?: Attempt }
type Intent = Omit<Operation, 'revision'>
// 1.1.0 can reset the base on restore without clearing fields it does not know.
const attempt = (edit?: Intent, known?: Known) =>
  edit && known && known.sent?.revision === known.revision ? known.sent : undefined
const unsent = ({ sent, sentAt, ...known }: Known): Known => known
type Session = {
  id: string
  role?: string
  revision?: number
  maxBatch?: number
  compactReceipts?: boolean
  histories?: { id: string; revision: number }[]
  access?: Access
  deleteLast?: boolean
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
const stringify = JSON.stringify
const jitter = (ms: number) => ms * (0.5 + Math.random() / 2)
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const hash = (bytes: Uint8Array) => bytesToHex(sha256(bytes))
const uid = () => bytesToHex(crypto.getRandomValues(new Uint8Array(16)))
const length = (value: unknown) => new TextEncoder().encode(stringify(value)).length
// What an operation can cost a server: the whole document, what it adds to the row, or a new row.
// Servers count storage in different ways, so compare all three.
const cost = (op: Remote, known: Remote) => [
  length([op.table, op.key, op.value]),
  length(op.value) - length(known.value),
  known.revision ? 0 : 1,
]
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
function documentValue(table: string, key: unknown, value: unknown): Document {
  const stack = new Set<object>()
  function visit(v: any, path: string): any {
    const bad = (kind: string, at = path): never => {
      throw Error(
        table +
          ' ' +
          stringify(key) +
          ': ' +
          (at || '$') +
          ' is ' +
          kind +
          '. Synchronized documents need plain JSON values.',
      )
    }
    const type = typeof v
    if (v === null || type === 'string' || type === 'boolean' || Number.isFinite(v)) return v
    if (type !== 'object') bad(type === 'number' ? String(v) : type)
    if (stack.has(v)) bad('circular')
    stack.add(v)
    let result
    if (Array.isArray(v)) {
      result = []
      for (let i = 0; i < v.length; i++) {
        const at = path + '[' + i + ']'
        if (!Object.hasOwn(v, i)) bad('an array hole', at)
        result.push(visit(v[i], at))
      }
    } else {
      const proto = Object.getPrototypeOf(v)
      if (proto && proto !== Object.prototype) bad('a ' + proto.constructor.name)
      result = Object.create(null)
      for (const k of Object.keys(v)) {
        const item = v[k]
        if (item !== undefined) result[k] = visit(item, path ? path + '.' + k : k)
      }
    }
    stack.delete(v)
    return result
  }
  return visit(value, '')
}
const own = (value: any, key: string) => (value && Object.hasOwn(value, key) ? value[key] : undefined)
const record = (v: any) =>
  v && typeof v === 'object' && !Array.isArray(v) && !Object.hasOwn(v, '$attachment')
function mapFields(b: any, l: any, r: any, visit: (b: any, l: any, r: any, key: string) => any) {
  const keys = new Set([...Object.keys(l), ...Object.keys(r), ...Object.keys(b ?? {})])
  return Object.fromEntries(
    Array.from(keys, (k) => [k, visit(own(b, k), own(l, k), own(r, k), k)]).filter(
      (entry) => entry[1] !== undefined,
    ),
  )
}
const objects = (b: any, l: any, r: any) => record(l) && record(r) && (b == null || record(b))
// After receipt eviction, matching fields confirm our earlier write. Keep this base
// for later edits too if another field still needs conflict resolution.
function confirmed(b: any, sent: any, r: any): any {
  if (same(sent, r)) return r
  return objects(b, sent, r) ? mapFields(b, sent, r, confirmed) : b
}
export function merge(base: Document, local: Document, remote: Document) {
  const fields: string[] = []
  function combine(b: any, l: any, r: any, path: string): any {
    if (same(l, r) || same(b, r)) return l
    if (same(b, l)) return r
    if (objects(b, l, r))
      return mapFields(b, l, r, (x, y, z, k) => combine(x, y, z, path ? path + '.' + k : k))
    fields.push(path || '$')
    return l
  }
  const value: Document = combine(base, local, remote, '')
  return { value, fields }
}
function differences(left: Document, right: Document) {
  const fields: string[] = []
  function visit(l: any, r: any, path: string) {
    if (same(l, r)) return
    if (record(l) && record(r)) {
      for (const k of new Set([...Object.keys(l), ...Object.keys(r)]))
        visit(own(l, k), own(r, k), path ? path + '.' + k : k)
    } else fields.push(path || '$')
  }
  visit(left, right, '')
  return fields
}
const active = new WeakSet<Database>()
export function createSync<S extends Database>(
  db: S,
  options: Options<keyof S['options']['tables'] & string>,
) {
  const { workspace, userId = '', endpoint, automatic = true } = options
  const tables = [...new Set(options.tables)].sort()
  if (!workspace) throw Error('Missing workspace')
  if (!tables.length) throw Error('Missing tables')
  for (const t of tables) if (!Object.hasOwn(db.options.tables, t)) throw Error('Unknown table ' + t)
  if (active.has(db)) throw Error('Cannot create duplicate sync')
  const binding = stringify([endpoint, workspace, userId, tables])
  const { batchSize } = options
  if (batchSize !== undefined && (!Number.isInteger(batchSize) || batchSize < 1))
    throw Error('Invalid batch size')
  const meta = '$quark',
    out = 'pending',
    base = 'base',
    issue = 'conflict'
  let status: Status = { state: 'idle', pending: 0, conflicts: 0, retries: 0, sent: 0, received: 0 }
  const listeners = new Set<(status: Status) => void>()
  function notify(fn: (status: Status) => void) {
    try {
      fn(status)
    } catch (error) {
      if (globalThis.reportError) globalThis.reportError(error)
      else void Promise.reject(error)
    }
  }
  const update = (patch: Partial<Status>) => {
    status = { ...status, ...patch }
    for (const fn of listeners) notify(fn)
    db.report(
      'sync',
      `${status.state} / ${status.pending} pending / ${status.conflicts} conflicts / ${status.retries} retries`,
    )
  }
  const key = (type: string, r: Pick<Remote, 'table' | 'key'>) => [type, r.table, r.key]
  const range = (...parts: string[]) => IDBKeyRange.bound(parts, [...parts, []])
  function bind(store: IDBObjectStore, fail: (e: unknown) => void, ready?: (cursor: number) => void) {
    const previous = store.get('binding'),
      cursor = ready && store.get('cursor')
    ;(cursor ?? previous).onsuccess = () => {
      let start = cursor?.result ?? 0
      if (previous.result === binding) return ready?.(start)
      const old = previous.result && JSON.parse(previous.result)
      const save = (principal?: string) => {
        const account = principal || old?.[2] || userId
        if ((old && old[1] !== workspace) || (account && userId && account !== userId))
          return fail(Error('Use a separate database for each user and workspace'))
        // A table may have been skipped anywhere in the old log. Bases suppress duplicate writes.
        if (old && tables.some((t) => !old[3].includes(t))) store.put((start = 0), 'cursor')
        store.put(binding, 'binding')
        if (!principal && account) store.put(account, 'principal')
        ready?.(start)
      }
      if (!userId && !old?.[2]) return save()
      const principal = store.get('principal')
      principal.onsuccess = () => save(principal.result)
    }
  }
  const validKey = (pk: unknown) => typeof pk === 'string' || Number.isFinite(pk)
  function intent(table: string, pk: IDBValidKey | undefined, value: unknown): Intent {
    if (!validKey(pk)) throw Error('Use string or number keys and bulkDelete')
    return { id: uid(), table, key: pk as string | number, value: documentValue(table, pk, value) }
  }
  // An edit of a row with an open conflict belongs in that conflict. Conflicts are rare, so ask
  // once per transaction whether there is any before looking for the one of each row.
  function conflicted(store: IDBObjectStore) {
    const edits: Intent[] = []
    let some: boolean | undefined
    function move(edit: Intent) {
      const open = store.get(key(issue, edit))
      open.onsuccess = () => {
        const conflict: Conflict | undefined = open.result
        if (!conflict) return
        if (conflict.refused) return void store.delete(key(issue, edit))
        store.delete(key(out, edit))
        const { fields } = merge(conflict.base, edit.value, conflict.remote.value)
        store.put(
          { ...conflict, local: edit.value, fields: fields.length ? fields : conflict.fields },
          key(issue, edit),
        )
      }
    }
    const first = store.getKey(range(issue))
    first.onsuccess = () => {
      some = first.result !== undefined
      for (const edit of edits.splice(0)) if (some) move(edit)
    }
    return (edit: Intent) => {
      if (some === undefined) edits.push(edit)
      else if (some) move(edit)
    }
  }
  // Remember the first change of each local transaction until its commit notification.
  const local = new WeakSet<Change>()
  const checks = new WeakMap<IDBTransaction, (edit: Intent) => void>()
  function hook(tx: IDBTransaction, c: Change, fail: (e: unknown) => void) {
    if (!tables.includes(c.table)) return
    const edit = intent(c.table, c.key, c.deleted ? null : c.value)
    const store = tx.objectStore(meta)
    let check = checks.get(tx)
    if (!check) {
      local.add(c)
      bind(store, fail)
      checks.set(tx, (check = conflicted(store)))
    }
    store.put(edit, key(out, edit))
    check(edit)
  }
  hook.cloneError = (table: string, rows: Record<string, unknown>[]) => {
    if (tables.includes(table))
      for (const row of rows) documentValue(table, row[db.options.tables[table].key], row)
  }
  db.hooks.add(hook)
  active.add(db)
  function read<T>(type: string, method: 'getAll' | 'getAllKeys') {
    return db.read<T>(meta, (store, done) => {
      const req = store[method](range(type))
      req.onsuccess = () => done(req.result as T)
    })
  }
  const conflicts = () => read<Conflict[]>(issue, 'getAll')
  async function stats() {
    const counts = await db.read<Pick<Status, 'pending' | 'conflicts'>>(meta, (s, done) => {
      const pending = s.count(range(out)),
        conflicts = s.count(range(issue))
      conflicts.onsuccess = () => done({ pending: pending.result, conflicts: conflicts.result })
    })
    update(counts)
    return status
  }
  // Receipts can settle the outbox without changing a single application row.
  const refresh = () => stats().catch(() => {})
  const receipts = globalThis.BroadcastChannel && new BroadcastChannel('quark-sync:' + db.name)
  if (receipts) receipts.onmessage = refresh
  const locks = globalThis.navigator?.locks
  const interval = options.interval ?? 30000
  let running = false,
    disposed = false,
    timer: ReturnType<typeof setTimeout> | undefined,
    due = 0,
    earliest = 0,
    pacedUntil = 0,
    inflight: Promise<void> | undefined,
    queued: Promise<void> | undefined
  let controller = new AbortController()
  async function send(action: string, body: any = {}, signal = controller.signal, token?: string) {
    token ??= await options.token()
    signal.throwIfAborted()
    const request = () =>
      (options.fetch ?? fetch)(
        endpoint.replace(/\/$/, '') + '/v1?' + new URLSearchParams({ workspace, action }),
        {
          method: 'POST',
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: stringify(body),
          signal,
        },
      )
    const response = await request().catch((error) => {
      if (
        error instanceof TypeError &&
        !signal.aborted &&
        ['session', 'stat', 'pull', 'download'].includes(action)
      )
        return request()
      throw error
    })
    const { ok, status } = response
    if (!ok) {
      // The server can say why, for example which attachment is missing.
      const reason = await response.json().then(
        (body) => (typeof body?.message === 'string' ? ': ' + body.message : ''),
        () => '',
      )
      throw Object.assign(Error(`Sync ${action} failed (${status})${reason}`), { status })
    }
    return response
  }
  async function call(action: string, body?: unknown, signal = controller.signal, token?: string) {
    const result = await (await send(action, body, signal, token)).json()
    signal.throwIfAborted()
    return result
  }
  type Metadata = { base?: Known; pending?: Intent; conflict?: Conflict }
  type MetadataKey = [keyof Metadata, string, string | number]
  const pendingKeys = async () =>
    (await read<MetadataKey[]>(out, 'getAllKeys')).filter((k) => tables.includes(k[1]))
  // Rows in a reservation or a pull group have distinct keys. Probe the range before
  // cloning documents: even consecutive integer keys can contain unrelated fractional
  // keys. Keep all reads ahead of the writes in this same transaction.
  function readBatch(
    store: IDBObjectStore,
    rows: Pick<Remote, 'table' | 'key'>[],
    kinds: (keyof Metadata)[],
    ready: (values: Metadata[]) => void,
  ) {
    const { table, key: first } = rows[0]
    const values: Metadata[] = rows.map(() => ({}))
    const positions = new Map<string | number, Metadata>()
    let low = first,
      high = first
    const batch =
      rows.length >= 3 &&
      rows.every((row, i) => {
        if (row.table !== table || typeof row.key !== typeof first) return false
        positions.set(row.key, values[i])
        if (row.key < low) low = row.key
        if (row.key > high) high = row.key
        return true
      })
    let left = kinds.length
    function complete() {
      if (!--left) ready(values)
    }
    kinds.forEach((kind) => {
      function exact() {
        const requests = rows.map((row) => store.get(key(kind, row)))
        requests.at(-1)!.onsuccess = () => {
          requests.forEach((request, i) => (values[i][kind] = request.result))
          complete()
        }
      }
      if (!batch) return exact()
      const bounds = IDBKeyRange.bound([kind, table, low], [kind, table, high])
      const keys = store.getAllKeys(bounds, rows.length + 1)
      keys.onsuccess = () => {
        const found = keys.result as MetadataKey[]
        if (!found.length) return complete()
        if (found.length > rows.length || found.some((k) => !positions.has(k[2]))) return exact()
        const records = store.getAll(bounds, found.length)
        records.onsuccess = () => {
          found.forEach((k, i) => (positions.get(k[2])![kind] = records.result[i]))
          complete()
        }
      }
    })
  }
  // Read the base and reserve exactly the operations going on the wire, under the same
  // lock as the write hook. Another tab can only replay the same batch member.
  function reserve(
    keys: MetadataKey[],
    follow: () => void,
    head: Attempt,
    replays: Map<string, Attempt | undefined>,
    refused: number[][],
    later?: MetadataKey[],
  ) {
    return db.run<[Operation[], number]>(
      [],
      [
        (tx, done) => {
          const s = tx.objectStore(meta)
          const rows = keys.map(([, table, key]) => ({ table, key }))
          readBatch(s, rows, [out, base], (values) => {
            const operations: Operation[] = []
            let bytes = 0,
              used = 0
            for (; used < keys.length; used++) {
              const edit = values[used].pending
              if (!edit) continue
              if (later && edit.value === null) {
                later.push(keys[used])
                continue
              }
              const known: Known = values[used].base ?? {
                table: edit.table,
                key: edit.key,
                revision: 0,
                value: null,
              }
              const sent = attempt(edit, known)
              const op = sent ?? { ...edit, revision: known.revision }
              // An attempt from this cycle was refused with its batch. An older one can have
              // reached the server, so it needs an answer even when the server is full. A restored
              // server can still have an older version of the row, which leaves less to store.
              if (
                refused.length &&
                known.shared === undefined &&
                (!sent || (replays.has(op.id) && !replays.get(op.id)))
              ) {
                const costs = cost(op, known)
                if (refused.some((other) => other.every((n, i) => n <= costs[i]))) {
                  if (sent) s.put(unsent(known), key(base, edit))
                  continue
                }
              }
              bytes += length(op)
              if (bytes > 1e6 && operations.length) break
              if (op.id !== edit.id) follow()
              // Splitting a refused batch can reserve a fresh operation again in this cycle.
              const previous = sent && (known.sentAt ?? { revision: sent.revision })
              if (!replays.has(op.id)) replays.set(op.id, previous)
              if (!previous) s.put({ ...known, sent: op, sentAt: head }, key(base, edit))
              else if (head.compactReceipts && !previous.compactReceipts) {
                // A retry after a server upgrade can itself lose its reply before rollback.
                s.put({ ...known, sentAt: { ...previous, compactReceipts: true } }, key(base, edit))
              }
              operations.push(op)
            }
            done([operations, used])
          })
        },
      ],
    )
  }
  const retry = Symbol(),
    // The access of the user is not the one that the session told.
    moved = Symbol()
  type Receipt = {
    id: string
    remote: Remote
    conflict?: boolean
    discardedThrough?: number
    ambiguous?: boolean
    refused?: string
    // The write can depend on a row that this device sends later.
    again?: boolean
  }
  function apply(
    rows: Remote[],
    follow: () => void,
    history?: string,
    cursor?: number,
    receipts?: Receipt[],
    refusal?: (known: Known) => void,
  ) {
    const selected = rows.filter((r) => tables.includes(r.table))
    const commit: Parameters<Database['run']>[1][number] = (tx, done, emit, fail) => {
      const s = tx.objectStore(meta),
        bound = s.get('binding'),
        position = s.get('cursor'),
        queuedKey = s.getKey(range(out)),
        conflictKey = s.getKey(range(issue)),
        current = s.get('history')
      current.onsuccess = () => {
        if (history && current.result !== history) return fail(retry)
        // A concurrent configuration change may have rewound the cursor for another table.
        if (cursor !== undefined && bound.result === binding && cursor >= (position.result ?? 0))
          s.put(cursor, 'cursor')
        group()
      }
      // Pipeline independent reads. A repeat must see all earlier writes, including a
      // constraint error that was converted to a conflict. Resume only after those finish.
      let index = 0
      const group = () => {
        if (index === selected.length) return done()
        const seen = new Set<string>()
        // On a clean first sync there is no pending or conflict record to look up.
        // Later groups can include records created earlier in this transaction.
        const check = index || queuedKey.result || conflictKey.result
        const start = index
        while (index < selected.length) {
          const { table, key: pk } = selected[index]
          const token = stringify([table, pk])
          if (seen.has(token)) break
          seen.add(token)
          index++
        }
        const batch = selected.slice(start, index)
        let remaining = batch.length
        const next = () => {
          if (!--remaining) group()
        }
        readBatch(s, batch, check ? [base, out, issue] : [base], (values) => {
          batch.forEach((remote, i) => {
            try {
              const { table, key: pk, revision, value } = remote
              const receipt = receipts?.[start + i]
              const { base: known, pending, conflict } = values[i]
              if (!known && !pending && !conflict && invalid.has(stringify([table, pk]))) return next()
              const sent = attempt(pending, known)
              const {
                key: field,
                indexes,
              }: { key: string; indexes: { fields: string[]; unique: boolean }[] } =
                db.options.tables[table]
              if (receipt) {
                if (!pending || sent?.id !== receipt.id) return next()
                const { refused } = receipt
                if (refused) {
                  const issued = { base: known!.value, local: pending.value, remote, history }
                  s.put(remote, key(base, remote))
                  // The server has not seen this edit, which can be the correction.
                  if (pending.id !== receipt.id) {
                    follow()
                    return next()
                  }
                  s.delete(key(out, remote))
                  s.put({ ...issued, fields: [], refused }, key(issue, remote))
                  return next()
                }
                if (same(sent.value, value)) {
                  if (refusal) {
                    s.put(unsent(known!), key(base, remote))
                    if (pending.id === receipt.id) refusal(known!)
                  } else {
                    s.put(remote, key(base, remote))
                    if (pending.id === receipt.id) s.delete(key(out, remote))
                  }
                  return next()
                }
              }
              const older =
                (!!receipt && revision < sent!.revision) || revision <= (known?.shared ?? -1)
              // A row that left can come back as it was, for someone who can read it again.
              const back = known?.value === null && value !== null
              if (older ? conflict : known && known.revision >= revision + +back) return next()
              // A different tab may have sent this row since our last empty queue read.
              if (sent && !receipt) return fail(retry)
              let prior = older ? value : conflict ? conflict.base : (known?.value ?? null)
              if (sent && sent.id !== pending?.id) prior = confirmed(prior, sent.value, value)
              // The server can store more than it received, such as a default of its database.
              if (receipt && !receipt.conflict) prior = sent!.value
              const local = pending ? pending.value : conflict?.local
              s.put(remote, key(base, remote))
              // A missing ancestor after a restore does not mean a deliberate deletion.
              const deleted = local !== undefined && (local === null) !== (value === null)
              const result =
                local === undefined
                  ? { value, fields: [] }
                  : deleted && !older && (known?.shared !== undefined || conflict?.fields.includes('$'))
                    ? { value: local, fields: ['$'] }
                    : merge(prior, local, value)
              if (pending) {
                s.delete(key(out, remote))
                if (same(local, value)) return next()
              }
              // Keep both possible ancestors for later pulls until the histories agree or
              // the user resolves the conflict. Either ancestor can be a deletion.
              const alternative = receipt?.ambiguous && !older ? sent?.value : conflict?.alternative
              const clash = (fields: string[]) => {
                s.put(
                  {
                    base: prior,
                    ...(alternative !== undefined && { alternative }),
                    local: local === undefined ? prior : local,
                    remote,
                    history,
                    fields,
                  },
                  key(issue, remote),
                )
                next()
              }
              // A document that names another primary key would be stored as a different row.
              // Keep it for review like a unique clash so one row cannot stop the whole page.
              const merged = result.value
              if (merged !== null && merged[field] !== pk)
                return clash([...new Set([field, ...result.fields])])
              if (result.fields.length) return clash(result.fields)
              if (alternative !== undefined && local !== undefined) {
                const accepted = merge(alternative, local, value)
                if (accepted.fields.length) return clash(accepted.fields)
                const fields = differences(result.value, accepted.value)
                if (fields.length) return clash(fields)
              }
              const store = tx.objectStore(table)
              const write = result.value === null ? store.delete(pk) : store.put(result.value)
              const finish = () => {
                if (conflict) s.delete(key(issue, remote))
                if (!same(result.value, value)) {
                  s.put({ id: uid(), table, key: pk, value: result.value }, key(out, remote))
                  if (receipt || conflict) follow()
                }
                emit({ table, key: pk, value: result.value, deleted: result.value === null })
                next()
              }
              if (!indexes.some((i) => i.unique)) return finish()
              write.onsuccess = finish
              write.onerror = (event) => {
                if (write.error?.name !== 'ConstraintError') return
                event.preventDefault()
                event.stopPropagation()
                clash([...new Set(indexes.flatMap((i) => (i.unique ? i.fields : [])))])
              }
            } catch (error) {
              fail(error)
            }
          })
        })
      }
    }
    return db.run<void>([...new Set(selected.map((r) => r.table))], [commit], true)
  }
  // Check the account and the server's history before exchanging changes. After a restore the
  // server reuses revision numbers and lacks the newest rows. Queue those that this device has.
  function join({ id, role, revision = Infinity, histories = [] }: Session, start: number) {
    return db.run<number>(
      [],
      [
        (tx, next, _, fail) => {
          const s = tx.objectStore(meta),
            principal = s.get('principal'),
            history = s.get('history'),
            cursor = s.get('cursor')
          cursor.onsuccess = () => {
            // A 1.1.0 binding can predate the first authenticated session.
            if (
              (userId && userId !== id) ||
              (principal.result !== undefined && principal.result !== id)
            ) {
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
            if (shared === Infinity && start > revision) shared = 0
            const latest = histories.at(-1)?.id
            if (latest && latest !== history.result) s.put(latest, 'history')
            if (shared === Infinity) {
              next(start)
              return
            }
            s.put(Math.min(cursor.result ?? 0, shared), 'cursor')
            // The backup can be older than the rules, which leaves changes without a record of
            // who could read the rows.
            s.delete('access')
            const rows = s.openCursor(range(base))
            rows.onsuccess = () => {
              const row = rows.result
              if (!row) {
                next(Math.min(start, shared))
                return
              }
              const known: Known = row.value
              if (Math.max(known.revision, known.shared ?? 0) > shared) {
                row.update({
                  ...known,
                  value: null,
                  revision: 0,
                  shared,
                  sent: undefined,
                  sentAt: undefined,
                })
                const queued = s.get(key(out, known)),
                  open = s.getKey(key(issue, known))
                open.onsuccess = () => {
                  // A pre-restore revision could now identify a different edit.
                  const edit: Intent | undefined = queued.result
                  if (
                    !attempt(edit, known) &&
                    (!known.revision || role === 'reader' || edit || open.result)
                  )
                    return
                  const { table, key: pk, value } = edit ?? known
                  s.put({ id: uid(), table, key: pk, value }, key(out, known))
                }
              } else if (known.sentAt && known.sentAt.revision > shared) {
                // The row survived, but the next attempt can be assigned a reused revision.
                row.update({ ...known, sentAt: { ...known.sentAt, revision: shared } })
              }
              row.continue()
            }
          }
        },
      ],
    )
  }
  // Remove the rows that the server no longer shows to this user. Returns whether there were any
  // rows with a rule.
  async function conceal(rules: Access['rules'], hidden: (row: Known) => boolean, signal: AbortSignal) {
    let any = false
    for (const table of tables) {
      if (!rules[table]) continue
      const found = await db.read<(string | number)[]>(meta, (store, done) => {
        const keys: (string | number)[] = []
        const rows = store.openCursor(range(base, table))
        rows.onsuccess = () => {
          const row = rows.result
          if (!row) return done(keys)
          any = true
          const known: Known = row.value
          if (known.value && hidden(known)) keys.push(known.key)
          row.continue()
        }
      })
      for (let i = 0; i < found.length; i += 200) {
        signal.throwIfAborted()
        await db.run(
          [table],
          [
            (tx, next, emit) => {
              const s = tx.objectStore(meta)
              for (const pk of found.slice(i, i + 200)) {
                const row = { table, key: pk }
                const known = s.get(key(base, row)),
                  queued = s.getKey(key(out, row)),
                  open = s.get(key(issue, row))
                open.onsuccess = () => {
                  // The server refuses a pending edit and it becomes a conflict.
                  if (queued.result || !known.result?.value || !hidden(known.result)) return
                  const conflict: Conflict | undefined = open.result
                  if (conflict) {
                    const remote = { ...row, value: null, revision: 0 }
                    s.put(remote, key(base, row))
                    s.put({ ...conflict, remote }, key(issue, row))
                    return
                  }
                  s.delete(key(base, row))
                  tx.objectStore(table).delete(pk)
                  emit({ table, key: pk, value: null, deleted: true })
                }
              }
              next()
            },
          ],
          true,
        )
      }
    }
    return any
  }
  // This access shows no row up to the cursor that the device lacks.
  const complete = (access?: Partial<Access>) =>
    db.run<void>(
      [],
      [
        (tx, next) => {
          const s = tx.objectStore(meta)
          if (access) s.put(stringify(access), 'access')
          else s.delete('access')
          next()
        },
      ],
    )
  const invalid = new Set<string>()
  async function adopt(signal: AbortSignal) {
    invalid.clear()
    let error: unknown
    const handle = await db.open()
    for (const table of tables) {
      // IndexedDB delivers these key lists before the following row request.
      function tracked(tx: IDBTransaction, low?: IDBValidKey, high?: IDBValidKey) {
        const known = new Set<IDBValidKey>()
        for (const t of [base, out, issue]) {
          const keys = tx
            .objectStore(meta)
            .getAllKeys(
              low === undefined
                ? range(t, table)
                : IDBKeyRange.bound([t, table, low], [t, table, high!]),
            )
          keys.onsuccess = () => {
            for (const k of keys.result) known.add((k as IDBValidKey[])[2])
          }
        }
        return known
      }
      const tx = handle.transaction([table, meta])
      const known = tracked(tx)
      const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
        tx.onabort = () => reject(tx.error)
        const rows = tx.objectStore(table).getAllKeys()
        rows.onsuccess = () => resolve(rows.result)
      })
      // Bound ranges by all local keys, even when only a few are missing.
      for (let i = 0; i < keys.length; i += 200) {
        signal.throwIfAborted()
        const part = keys.slice(i, i + 200).filter((k) => !known.has(k))
        if (!part.length) continue
        const low = part[0],
          high = part.at(-1)!
        await db.run(
          [table],
          [
            (tx, next) => {
              const claimed = tracked(tx, low, high)
              const read = tx.objectStore(table).getAll(IDBKeyRange.bound(low, high))
              read.onsuccess = () => {
                for (const value of read.result) {
                  const pk = value[db.options.tables[table].key]
                  if (validKey(pk) && (!part.includes(pk) || claimed.has(pk))) continue
                  let op
                  try {
                    op = intent(table, pk, value)
                  } catch (e) {
                    error ??= e
                    invalid.add(stringify([table, pk]))
                    continue
                  }
                  tx.objectStore(meta).put(op, key(out, op))
                }
              }
              next()
            },
          ],
        )
      }
    }
    return error
  }
  let scan = true
  async function cycle(signal: AbortSignal, follow: () => void) {
    const start = await db.run<number>(
      [],
      [(tx, next, _, fail) => bind(tx.objectStore(meta), fail, next)],
    )
    const token = await options.token()
    // Version 1.1.0 sent no number.
    const user: Session = await call('session', { version: 2 }, signal, token)
    let cursor = await join(user, start),
      snapshot = false,
      current = false
    let failure: unknown
    if (scan && user.role !== 'reader') {
      failure = await adopt(signal)
      scan = false
    }
    signal.throwIfAborted()
    if (running && automatic && !stream) connect()
    const access = user.access && stringify(user.access)
    let previous = await db.metadata<string>('access')
    if (access !== previous && !start) {
      const row = await db.read<IDBValidKey | undefined>(meta, (store, done) => {
        const first = store.getKey(range(base))
        first.onsuccess = () => done(first.result)
      })
      // A device without rows lacks nothing. An interrupted first download continues where it was.
      if (!row) {
        await complete(user.access)
        previous = access
      }
    }
    const history = user.histories?.at(-1)?.id
    const head = { revision: user.revision ?? cursor, compactReceipts: user.compactReceipts }
    const replays = new Map<string, Attempt | undefined>()
    // Freeze membership, not values. A hot key cannot starve the pull or a later key.
    const keys = await pendingKeys()
    // Each batch and each page costs a round trip, so let them grow. Storing one also holds the
    // write lock of the database. Stop once that takes long enough to delay a local edit.
    const most = Math.min(batchSize ?? (user.maxBatch ? 500 : 32), user.maxBatch || Infinity)
    const first = Math.min(batchSize ?? 32, most)
    const quick = async (work: Promise<void>) => {
      const start = performance.now()
      await work
      return performance.now() - start < 50
    }
    const refused: number[][] = []
    const late = new Set<string>()
    let size = first,
      offset = 0
    // Deleting a row can make the server delete those that refer to it. Send the rows that moved
    // elsewhere first, unless everything fits in one batch.
    const total = user.deleteLast ? keys.length : 0
    while (offset < keys.length) {
      signal.throwIfAborted()
      const part = keys.slice(offset, offset + size)
      const later = offset < total && offset + size < keys.length ? ([] as MetadataKey[]) : undefined
      const [operations, used] = await reserve(part, follow, head, replays, refused, later)
      offset += used
      if (later) keys.push(...later)
      if (!operations.length) {
        size = Math.min(most, size * 2)
        continue
      }
      current = false
      let reply: {
        results: Receipt[]
        compactReceipts?: boolean
        previous?: number
        access?: string
      }
      try {
        reply = await call('push', { operations, history }, signal, token)
      } catch (error) {
        // Missing attachments, request limits and storage quota roll back the whole batch.
        // Isolate the refused row so smaller edits, deletions and pulls can still proceed.
        if (![409, 413, 507].includes((error as any)?.status)) throw error
        if (operations.length > 1) {
          size = operations.length >> 1
          offset -= used
        } else {
          const [remote] = operations
          const receipt = { id: remote.id, remote }
          await apply(operations, follow, history, undefined, [receipt], (known) => {
            failure ??= error
            // A full server would also refuse a row that costs no less than this one in any way.
            // Leave those for the next cycle and go on with the rest.
            if ((error as any).status === 507) refused.push(cost(remote, known))
          })
        }
        continue
      }
      const { results } = reply
      if (results.length !== operations.length) throw Error('Incomplete receipts')
      // Send the batch again once the device knows the access that decided this.
      if (reply.access !== user.access?.id) throw moved
      const settled: Receipt[] = []
      for (const [i, result] of results.entries()) {
        const { id, conflict, remote, discardedThrough = 0, again } = result
        const op = operations[i]
        if (
          op.id !== id ||
          remote.key !== op.key ||
          remote.table !== op.table ||
          (conflict && !result.refused && remote.revision === op.revision)
        )
          throw Error('Invalid receipt')
        if (again && !late.has(id)) {
          late.add(id)
          keys.push([out, op.table, op.key])
          continue
        }
        settled.push(result)
        // A later batch in this cycle can already rule out these revisions.
        head.revision = Math.max(head.revision, remote.revision)
        const previous = replays.get(id)
        replays.delete(id)
        if (conflict && previous) {
          // An accepted attempt must be newer than the first session, and a different
          // document needs another revision after that. 1.1.0 cannot read compact receipts.
          result.ambiguous =
            remote.revision > previous.revision + 1 &&
            (discardedThrough > previous.revision ||
              (!!previous.compactReceipts && !reply.compactReceipts))
        }
      }
      // Before this batch the server had nothing that this device lacks, and the batch added
      // only what the device sent. Move the cursor past it instead of downloading it again.
      current = (reply.previous ?? Infinity) <= cursor
      if (current) cursor = Math.max(cursor, ...results.map((r) => r.remote.revision))
      const work = apply(
        settled.map((r) => r.remote),
        follow,
        history,
        current ? cursor : undefined,
        settled,
      )
      // A refused batch was split. Return to the first size whatever the speed.
      if ((await quick(work)) || size < first) size = Math.min(most, size * 2)
      if (!disposed) receipts?.postMessage(0)
      update({ sent: status.sent + settled.length })
    }
    if (keys.length) refresh()
    let stored = cursor,
      limit = 128,
      arrived: Set<string> | undefined
    const pull = async (request: object) => {
      const page = await call('pull', { ...request, history, limit }, signal, token)
      if (page.access !== user.access?.id) throw moved
      return page
    }
    const named = ({ table, key }: Remote) => stringify([table, key])
    const { rules, grants } = user.access ?? { rules: {}, grants: {} }
    if (access !== previous) {
      current = false
      const before: Partial<Access> = JSON.parse(previous ?? '{}')
      const hidden = ({ table, value }: Known) => !readable(value, rules[table], grants)
      if (before.rules && tables.every((t) => same(before.rules![t], rules[t]))) {
        // Say what stays complete before any row leaves. Without an identity it never equals the
        // access of a session, so whatever stops this, the next cycle does the rest.
        const kept: Record<string, (string | number)[]> = {},
          only: typeof kept = {}
        for (const [field, values] of Object.entries(grants)) {
          const had = new Set(before.grants?.[field])
          kept[field] = values.filter((v) => had.has(v))
          const added = values.filter((v) => !had.has(v))
          if (added.length) only[field] = added
        }
        await complete({ rules, grants: kept })
        await conceal(rules, hidden, signal)
        let page = { cursor: 0, more: Object.keys(only).length > 0, changes: [] as Remote[] }
        while (page.more) {
          page = await pull({ cursor: page.cursor, only })
          await apply(page.changes, follow, history)
          update({ received: status.received + page.changes.length })
        }
        await complete(user.access)
        previous = access
      } else {
        // Rows from before the cursor can have come within reach. The server may also have no
        // record of who could read the rows that changed before it had these rules.
        await complete({})
        if (await conceal(rules, hidden, signal)) arrived = new Set()
        snapshot = true
        cursor = 0
      }
    }
    while (!current) {
      const page = await pull({ cursor, snapshot })
      if (page.expired) {
        cursor = 0
        snapshot = true
        continue
      }
      cursor = page.cursor
      const partial = snapshot && page.more
      for (const row of arrived ? page.changes : []) if (row.value) arrived!.add(named(row))
      if (page.changes.length || (!partial && cursor !== stored)) {
        const work = apply(page.changes, follow, history, partial ? undefined : (stored = cursor))
        if (await quick(work)) limit = Math.min(1000, limit * 2)
      }
      update({ received: status.received + page.changes.length })
      if (!page.more) break
    }
    if (arrived)
      await conceal(rules, (row) => row.revision <= cursor && !arrived!.has(named(row)), signal)
    if (access !== previous) await complete(user.access)
    if (failure) throw failure
  }
  function schedule(delay = 40) {
    if (!running || !automatic || inflight) return
    const now = Date.now()
    const next = Math.max(earliest, now + delay)
    if (timer && due <= next) return
    due = next
    clearTimeout(timer)
    // Timers can fire a millisecond early.
    timer = setTimeout(() => {
      if (Date.now() >= earliest) return online()
      timer = undefined
      schedule(0)
    }, next - now)
  }
  const flush = () => run(true)
  function run(explicit: boolean): Promise<void> {
    if (disposed) return Promise.reject(Error('Sync disposed'))
    const { signal } = controller
    if (inflight && !explicit) return inflight
    if (inflight) return (queued ??= inflight.then(() => (signal.aborted ? undefined : flush())))
    clearTimeout(timer)
    timer = undefined
    const task = async () => {
      if (signal.aborted) return
      earliest = pacedUntil = Date.now() + 250
      let remaining = 0,
        moves = 0
      try {
        update({ state: 'syncing', error: undefined })
        let manual = !running || !automatic
        while (!signal.aborted) {
          // A replay or merge can leave an edit from before the call unacknowledged.
          let follow = false
          try {
            await cycle(signal, () => {
              follow = true
            })
          } catch (error) {
            if (error === moved && ++moves > 4)
              throw Error(
                'The access of this user changes in every request. Check what authorize() returns',
              )
            if (error === retry || error === moved) continue
            throw error
          }
          await stats()
          remaining = status.pending && (await pendingKeys()).length
          if (!remaining || !explicit || (!follow && (!manual || queued))) break
          manual = false
        }
        if (!signal.aborted) update({ state: 'ready', retries: 0 })
      } catch (error) {
        if (signal.aborted) return
        await refresh()
        if (signal.aborted) return
        // Writes and hints may advance a poll, but must respect the retry delay.
        earliest = Date.now() + jitter(Math.min(60000, 500 * 2 ** status.retries))
        update({
          state: globalThis.navigator?.onLine === false ? 'offline' : 'error',
          error,
          retries: status.retries + 1,
        })
        throw error
      } finally {
        if (!signal.aborted) {
          inflight = queued = undefined
          schedule(status.retries || remaining ? 0 : interval)
        }
      }
    }
    return (inflight = locks
      ? locks.request<void>('quark:' + db.name, task)
      : Promise.resolve().then(task))
  }
  async function hint(frame: string, signal: AbortSignal) {
    // Our own push can be announced before its response. Compare after the pull commits.
    const id = /^id: *(\d+)\s*$/m.exec(frame)
    await inflight?.catch(() => {})
    if (!signal.aborted && (!id || +id[1] > ((await db.metadata<number>('cursor')) ?? 0))) schedule()
  }
  async function events(signal: AbortSignal) {
    let backoff = 1000
    while (!signal.aborted) {
      let opened = Infinity
      try {
        const reader = (await send('events', {}, signal)).body!.getReader()
        opened = Date.now()
        const decoder = new TextDecoder()
        let text = ''
        for (;;) {
          const part = await reader.read()
          if (part.done || signal.aborted) break
          const frames = (text + decoder.decode(part.value, { stream: true })).split(/\r?\n\r?\n/)
          text = frames.pop()!
          for (const frame of frames)
            if (/^(data:|: ready)/m.test(frame)) void hint(frame, signal).catch(() => {})
        }
      } catch {}
      if (signal.aborted) return
      if (Date.now() - opened >= 5000) backoff = 1000
      else {
        await wait(jitter(backoff))
        backoff = Math.min(60000, backoff * 2)
      }
    }
  }
  const doc = globalThis.document
  const hidden = () => doc?.visibilityState === 'hidden'
  const foreground = 'quark-visible:' + stringify([db.name, tables])
  let stream: AbortController | undefined
  let release: (() => void) | undefined
  function connect() {
    if (locks && hidden()) return
    const { signal } = (stream = new AbortController())
    const lifetime = new Promise<void>((resolve) => {
      signal.onabort = () => resolve()
    })
    if (locks)
      void locks.request(foreground, { mode: 'shared', signal }, () => lifetime).catch(() => {})
    if (options.events === false) return
    const listen = () => {
      if (!signal.aborted) void events(signal)
      return lifetime
    }
    if (locks) void locks.request('quark-events:' + db.name, { signal }, listen).catch(() => {})
    else listen()
  }
  async function online() {
    // A tab can become visible after the current cycle skipped its stream.
    const { signal } = controller
    await inflight?.catch(() => {})
    if (signal.aborted) return
    const ticket = timer
    const start = () => run(false).catch(() => {})
    if (!locks) return void start()
    // Never queue a background tab ahead of a visible one or pace it across a timer.
    const background = hidden()
    void locks
      .request(
        background ? foreground : 'quark-pace:' + db.name,
        { ifAvailable: background },
        async (lock) => {
          if (signal.aborted || timer !== ticket) return
          if (background !== hidden()) return online()
          if (lock === null) {
            timer = undefined
            return schedule(status.pending ? 1000 : interval)
          }
          await start()
          if (background) return
          const until = pacedUntil
          while (!signal.aborted && !hidden() && Date.now() < until)
            await new Promise<void>((resolve) => {
              release = resolve
              setTimeout(resolve, until - Date.now())
            })
          release = undefined
        },
      )
      .catch(() => {})
  }
  function visible() {
    if (!hidden()) online()
    else if (!locks) return
    release?.()
    stream?.abort()
    stream = undefined
  }
  const unobserve = db.observe((e) => {
    if (!e.changes.some((c) => tables.includes(c.table))) return
    // Only the writing tab needs to wake in the background. Peers still poll if it closes.
    const wake = !locks || !hidden() || e.changes.some((c) => local.has(c))
    void stats()
      .then(async () => {
        await inflight
        if (wake && status.pending) schedule()
      })
      .catch(() => {})
  })
  function stop() {
    running = false
    release?.()
    clearTimeout(timer)
    controller.abort()
    controller = new AbortController()
    inflight = queued = undefined
    timer = undefined
    stream?.abort()
    stream = undefined
    doc?.removeEventListener('visibilitychange', visible)
    globalThis.removeEventListener?.('online', online)
    update({ state: 'idle', error: undefined, retries: 0 })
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
      scan = true
      if (!running) {
        running = true
        if (automatic) {
          globalThis.addEventListener?.('online', online)
          doc?.addEventListener('visibilitychange', visible)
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
      receipts?.close()
      stop()
      unobserve()
      db.hooks.delete(hook)
      active.delete(db)
    },
    getStatus: () => status,
    subscribe(fn: (state: Status) => void) {
      listeners.add(fn)
      notify(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    async resolve(conflict: Conflict, choice: 'local' | 'remote' | Document) {
      const { remote } = conflict
      if (disposed || !tables.includes(remote.table)) throw Error('Inactive sync table')
      const value = choice === 'local' ? conflict.local : choice === 'remote' ? remote.value : choice
      if (value !== null && value[db.options.tables[remote.table].key] !== remote.key)
        throw Error('Primary key mismatch')
      documentValue(remote.table, remote.key, value)
      await db.run(
        [remote.table],
        [
          (tx, next, emit, fail) => {
            const s = tx.objectStore(meta),
              store = tx.objectStore(remote.table)
            if (choice === 'remote') bind(s, fail)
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
