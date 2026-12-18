type Key = IDBValidKey
type Field<T> = { [P in keyof T]-?: NonNullable<T[P]> extends Key ? P : never }[keyof T] & string
type Definition = { key: string; auto: boolean; indexes: { fields: string[]; unique: boolean }[] }
export function table<T extends object>() {
  return {
    primaryKey<P extends Field<T>, A extends boolean = false>(
      key: P,
      options?: { autoIncrement: A & (number extends T[P] ? boolean : false) },
    ) {
      return new Schema<T, P, P, A>(key, !!options?.autoIncrement)
    },
  }
}
export class Schema<
  T,
  P extends Field<T>,
  F extends Field<T>,
  A extends boolean,
> implements Definition {
  declare readonly types: [T, P, F, A]
  constructor(
    readonly key: P,
    readonly auto: boolean,
    readonly indexes: Definition['indexes'] = [],
  ) {}
  index<I extends Field<T>>(path: I | readonly [I, ...I[]], options: { unique?: boolean } = {}) {
    const fields = typeof path === 'string' ? [path] : [...path]
    const name = fields.join('+')
    if (
      fields.some((k) => !k || k.includes('+')) ||
      this.indexes.some((i) => i.fields.join('+') === name)
    )
      throw Error('Invalid or duplicate index')
    return new Schema<T, P, F | I, A>(this.key, this.auto, [
      ...this.indexes,
      { fields, unique: !!options.unique },
    ])
  }
}
type Spec = Record<string, Definition & { types: [any, any, any, any] }>
type StoreOf<S extends Spec[string]> = S['types'] extends [
  infer T,
  infer P extends string,
  infer F extends string,
  infer A extends boolean,
]
  ? Store<T, P & Field<T>, F & Field<T>, A>
  : never
type Writer<S extends Spec[string]> = Pick<
  StoreOf<S>,
  'put' | 'add' | 'delete' | 'update' | 'clear' | 'bulkPut' | 'bulkDelete'
>
type Commands<S extends Spec[string]> = {
  [K in keyof Writer<S>]: (...args: Parameters<Writer<S>[K]>) => void
}
type Config<S extends Spec> = {
  version: number
  tables: S
  blocked?: (event: IDBVersionChangeEvent) => void
  versionchange?: (event: IDBVersionChangeEvent) => void
  migrations?: Record<number, (tx: IDBTransaction) => void>
  migrateOnCreate?: boolean
  drop?: string[]
}
export type Change = {
  table: string
  key?: Key
  value?: any
  old?: any
  known?: boolean
  deleted?: boolean
}
export type Commit = { changes: Change[]; revision: number; external?: boolean }
type Command = (
  tx: IDBTransaction,
  next: (value?: any, pending?: IDBRequest) => void,
  emit: (change: Change, batch?: Change) => void,
  fail: (e: unknown) => void,
  serial: boolean,
) => unknown
type Listener = (commit: Commit) => void
type Scope = Record<string, Commands<any>>
const meta = '$quark'
const releasePublisher = Symbol()
const revisionHint = Symbol()
// Adjacent writers share only a clock hint and a send-only channel.
// Neither holds a database connection, listener or application record.
type ClockHint = { name: string; value: number; stale?: boolean; sender?: BroadcastChannel }
let recent: ClockHint | undefined
const queued = Symbol()
const updating = Symbol()
type UpdateCommand<T> = Command & {
  [updating]?: string
  key?: unknown
  following?: UpdateCommand<T>
  row?: T
}
// Event dispatch is a property of the page. Reuse the observed gaps across
// databases in that page without carrying timing state to a different document.
const dispatchers = new WeakMap<Document, { remaining: number; streak: number }>()
function schedule(tx?: IDBTransaction, gaps = 0) {
  if (typeof document === 'undefined') return
  let probe = dispatchers.get(document)
  if (!probe) dispatchers.set(document, (probe = { remaining: 6, streak: 0 }))
  // Measure only the first few gaps. Require two frame-sized delays.
  if (!tx || !probe.remaining || !gaps || probe.streak === 2) return probe
  let first: number | undefined
  const measure = () => {
    const now = performance.now()
    if (first !== undefined) {
      if (probe.remaining && probe.streak < 2) {
        probe.remaining--
        probe.streak = now - first >= 8 ? probe.streak + 1 : 0
      }
      if (!--gaps || !probe.remaining || probe.streak === 2)
        tx.removeEventListener('success', measure, true)
    }
    first = now
  }
  tx.addEventListener('success', measure, true)
  return probe
}
let sender: number | string | undefined
function originId() {
  return (sender ??=
    typeof crypto === 'undefined'
      ? Math.random()
      : crypto.getRandomValues(new Uint32Array(4)).join('-'))
}
type Receiver = (summary: Commit, detail?: Commit) => void
const peers = new Map<string, Set<Receiver>>()
function synchronous(value: any) {
  if (value?.then) {
    Promise.resolve(value).catch(() => {})
    throw TypeError('Use a synchronous transaction callback')
  }
}
// A hook may be able to diagnose a bad field even when cloning fails before its first call.
function snapshot(db: Database, table: string, values: readonly unknown[]) {
  try {
    return structuredClone(values)
  } catch (error) {
    if ((error as DOMException)?.name === 'DataCloneError')
      for (const hook of db.hooks)
        (hook as { cloneError?: (table: string, values: readonly unknown[]) => void }).cloneError?.(
          table,
          values,
        )
    throw error
  }
}
function addIndex(store: IDBObjectStore, index: Definition['indexes'][number]) {
  const { fields, unique } = index
  store.createIndex(fields.join('+'), fields.length === 1 ? fields[0] : fields, { unique })
}

function createStore(db: IDBDatabase, name: string, def: Definition) {
  const store = db.createObjectStore(name, { keyPath: def.key, autoIncrement: def.auto })
  for (const index of def.indexes) addIndex(store, index)
}
// With `keep`, leave what the migrations may still read and report whether anything is left to drop.
function schema(db: IDBDatabase, options: Config<any>, upgrade?: IDBTransaction, keep = false) {
  const { tables, drop } = options
  let kept = false
  const requireDrop = (name: string) => {
    if (!upgrade || !drop?.includes(name)) throw Error('Declare drop for ' + name + ' and bump version')
  }
  const stores = db.objectStoreNames
  if (!stores.contains(meta)) {
    if (!upgrade) throw Error('Missing metadata. Bump version')
    db.createObjectStore(meta)
  }
  const names = Object.keys(tables)
  // A same-version reopen checks each expected store below. Only a surplus
  // or an upgrade needs a second pass for undeclared stores.
  if (upgrade || stores.length > names.length + 1)
    for (const name of Array.from(stores)) {
      if (name !== meta && !Object.hasOwn(tables, name)) {
        requireDrop(name)
        if (keep) kept = true
        else db.deleteObjectStore(name)
      }
    }
  // A reopen inspects descriptors only. Do not include the revision store
  // in the readonly transaction or create a transaction for an empty schema.
  if (!names.length) return kept
  // Creating the transaction checks every requested name in one native call.
  const tx = upgrade ?? db.transaction(names)
  for (const name of names) {
    const def: Definition = tables[name]
    let store = !upgrade || stores.contains(name) ? tx.objectStore(name) : undefined
    if (store && (store.keyPath !== def.key || store.autoIncrement !== def.auto)) {
      requireDrop(name)
      db.deleteObjectStore(name)
      store = undefined
    }
    if (!store) {
      createStore(db, name, def)
      continue
    }
    const indexes = store.indexNames
    for (const item of def.indexes) {
      const fields = item.fields,
        key = fields.join('+')
      if (indexes.contains(key)) {
        const index = store.index(key),
          path = index.keyPath
        if (
          index.unique === item.unique &&
          !index.multiEntry &&
          (typeof path === 'string'
            ? fields.length === 1 && fields[0] === path
            : fields.length > 1 &&
              path.length === fields.length &&
              path.every((v, i) => v === fields[i]))
        )
          continue
        requireDrop(name + '.' + key)
        store.deleteIndex(key)
      }
      if (!upgrade) throw Error('Missing index. Bump version')
      addIndex(store, item)
    }
    // Use the current names after an upgrade has created or replaced indexes.
    if (store.indexNames.length > def.indexes.length)
      for (const key of Array.from(store.indexNames))
        if (!def.indexes.some((i) => i.fields.join('+') === key)) {
          requireDrop(name + '.' + key)
          // An old unique index could reject the rows that a migration writes.
          if (keep && !store.index(key).unique) kept = true
          else store.deleteIndex(key)
        }
  }
  return kept
}
// Requests of a migration can issue further requests as they succeed. Keep one read queued
// behind them. Once it is the only one to complete, continue in the same transaction.
function settled(tx: IDBTransaction, next: () => void) {
  let last: IDBRequest | undefined,
    busy = false
  const seen = (event: Event) => {
    if (event.target !== last) busy = true
  }
  const wait = () => {
    busy = false
    last = tx.objectStore(meta).get('revision')
    last.onsuccess = () => {
      if (busy) return wait()
      for (const type of ['success', 'error']) tx.removeEventListener(type, seen, true)
      next()
    }
  }
  for (const type of ['success', 'error']) tx.addEventListener(type, seen, true)
  wait()
}
export class Database<S extends Spec = any> {
  private connection: Promise<IDBDatabase> | undefined = undefined
  private pending: Map<string, IDBTransaction> | undefined = undefined
  private channel: BroadcastChannel | undefined = undefined
  // A scheduling hint only. The persisted value inside each transaction wins.
  private [revisionHint]: ClockHint
  private listeners: Map<Listener, boolean> | undefined = undefined
  readonly hooks = new Set<(tx: IDBTransaction, change: Change, fail: (e: unknown) => void) => void>()
  readonly diagnostics = new Set<(event: { type: string; detail: string; ms?: number }) => void>()
  constructor(
    readonly name: string,
    readonly options: Config<S>,
  ) {
    this[revisionHint] = { name, value: 0 }
    if (!Number.isSafeInteger(options.version) || options.version < 1 || !name)
      throw Error('Invalid database name or version')
    for (const key of Object.keys(options.tables)) {
      if (!key || key.startsWith('$') || key in this || key === 'then')
        throw Error('Reserved table name ' + key)
      ;(this as any)[key] = new Store(this, key)
    }
  }
  open() {
    if (!this.connection) {
      const pending = new Promise<IDBDatabase>((resolve, reject) => {
        let initialized = false
        const request = indexedDB.open(this.name, this.options.version)
        request.onblocked = (e) => this.options.blocked?.(e)
        request.onupgradeneeded = ({ oldVersion }) => {
          const tx = request.transaction!
          const attempt = (work: () => void) => {
            try {
              work()
            } catch (err) {
              // A migration can abort the upgrade itself. The request then reports that.
              try {
                tx.abort()
                reject(err)
              } catch {}
            }
          }
          attempt(() => {
            const { result } = request
            const { tables, migrations, version } = this.options
            // Preserve 1.0 seed migrations. Upgrade-only copies can explicitly skip creation.
            if (!oldVersion) {
              result.createObjectStore(meta)
              for (const name of Object.keys(tables)) createStore(result, name, tables[name])
              if (!migrations || this.options.migrateOnCreate === false) {
                initialized = true
                return
              }
            }
            const pending = Object.entries(migrations ?? {}).filter(
              ([v]) => +v > oldVersion && +v <= version,
            )
            initialized = !pending.length
            const kept = oldVersion && schema(result, this.options, tx, !initialized)
            // A device can skip releases. Start each migration after the previous one has finished
            // and drop the old tables last, so that all of them find the data they were written for.
            const step = () =>
              attempt(() => {
                const migration = pending.shift()
                if (migration) synchronous(migration[1](tx))
                else if (kept) schema(result, this.options, tx)
                if (migration && (pending.length || kept)) settled(tx, step)
              })
            step()
          })
        }
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const reset = () => {
            if (this.connection === pending) {
              this.connection = undefined
              this[releasePublisher]()
              this.pending?.clear()
            }
          }
          db.onversionchange = (e) => {
            db.close()
            reset()
            this.options.versionchange?.(e)
          }
          db.onclose = reset
          try {
            if (!initialized) schema(db, this.options)
            resolve(db)
          } catch (e) {
            db.close()
            reject(
              (e as DOMException)?.name === 'NotFoundError' ? Error('Missing table. Bump version') : e,
            )
          }
        }
      })
      this.connection = pending
      pending.catch(() => {
        if (this.connection === pending) this.connection = undefined
      })
    }
    return this.connection
  }
  private [releasePublisher]() {
    const hint = this[revisionHint]
    if (recent === hint) recent = undefined
    hint.sender?.close()
    hint.sender = undefined
  }
  close() {
    this[releasePublisher]()
    this.pending?.clear()
    this.connection?.then(
      (db) => db.close(),
      () => {},
    )
    this.connection = undefined
  }
  private receive: Receiver = (summary, detail = summary) => {
    this.listeners?.forEach((expand, fn) => fn(expand ? detail : summary))
  }
  observe(fn: Listener, options?: { detailed?: boolean }) {
    const name = this.name
    const listeners = (this.listeners ??= new Map())
    if (!listeners.size) {
      if (!peers.has(name)) peers.set(name, new Set())
      peers.get(name)!.add(this.receive)
      if (typeof BroadcastChannel !== 'undefined') {
        this.channel = new BroadcastChannel('quark:' + name)
        this.channel.onmessage = (e) => {
          if (e.data.sender !== originId()) this.receive(e.data)
        }
      }
    }
    listeners.set(fn, !!options?.detailed)
    return () => {
      listeners.delete(fn)
      if (!listeners.size) {
        this.channel?.close()
        this.channel = undefined
        const group = peers.get(name)
        group?.delete(this.receive)
        if (!group?.size) peers.delete(name)
      }
    }
  }
  private broadcast(event: Commit, detail?: Commit) {
    const name = this.name
    // One delivery per local listener. Cross-context messages contain no records.
    peers.get(name)?.forEach((fn) => fn(event, detail))
    if (typeof BroadcastChannel !== 'undefined') {
      const hint = this[revisionHint]
      let channel = this.channel ?? hint.sender
      if (!channel) {
        channel = hint.sender = new BroadcastChannel('quark:' + name)
        // A send-only channel must not keep a Node process alive.
        ;(channel as BroadcastChannel & { unref?: () => void }).unref?.()
      }
      channel.postMessage({
        sender: originId(),
        revision: event.revision,
        external: true,
        changes:
          event.changes.length === 1
            ? [{ table: event.changes[0].table }]
            : Array.from(new Set(event.changes.map((c) => c.table)), (table) => ({ table })),
      })
      if (!this.connection) this[releasePublisher]()
    }
  }
  refresh(...tables: string[]) {
    this.broadcast({
      revision: 0,
      changes: (tables.length ? tables : Object.keys(this.options.tables)).map((table) => ({ table })),
    })
  }
  report(type: string, detail: string, ms?: number) {
    for (const fn of this.diagnostics) fn({ type, detail, ms })
  }
  async read<R>(
    name: string,
    work: (
      store: IDBObjectStore,
      done: (value: R, detail?: string) => void,
      fail: (err: unknown) => void,
    ) => void,
  ): Promise<R> {
    const db = await this.open()
    const pending = (this.pending ??= new Map())
    let tx = pending.get(name)
    if (!tx) {
      tx = db.transaction(name)
      pending.set(name, tx)
      queueMicrotask(() => pending.delete(name))
    }
    const start = this.diagnostics.size ? performance.now() : 0
    return new Promise<R>((resolve, reject) => {
      tx!.addEventListener(
        'abort',
        () => reject(tx!.error ?? new DOMException('Aborted', 'AbortError')),
        { once: true },
      )
      work(
        tx!.objectStore(name),
        (v, detail = name) => {
          if (start) this.report('read', detail, performance.now() - start)
          resolve(v)
        },
        reject,
      )
    })
  }
  metadata<R = unknown>(key: Key) {
    return this.read<R | undefined>(meta, (s, done) => {
      const req = s.get(key)
      req.onsuccess = () => done(req.result)
    })
  }
  async run<R>(names: string[], commands: Command[], remote = false): Promise<R> {
    const db = await this.open()
    if (this.pending?.size) this.pending.clear()
    const start = this.diagnostics.size ? performance.now() : 0
    return new Promise<R>((resolve, reject) => {
      const tx = db.transaction([...names, meta], 'readwrite')
      const internal = tx.objectStore(meta),
        changes: Change[] = []
      const serial = schedule()?.streak === 2
      const warm = recent === this[revisionHint]
      if (!warm && recent?.name === this.name) {
        this[releasePublisher]()
        this[revisionHint] = recent
      }
      const hint = this[revisionHint]
      if (this.connection) recent = hint
      // After a handoff or a missed prediction, read the stored revision
      // first. A warm updater can overlap the row and revision requests.
      const pipeline = !serial && commands.length
      const predict = pipeline && !hint.stale
      const rowFirst =
        predict && warm && hint.value && (commands[0] as UpdateCommand<unknown>)[updating]
      let clock = pipeline && !rowFirst ? internal.get('revision') : undefined
      let prediction = 0,
        index = 0,
        revision = 0,
        result: R,
        resultRequest: IDBRequest | undefined,
        error: unknown
      const fail = (e: unknown) => {
        error = e
        try {
          tx.abort()
        } catch {}
      }
      // Keep one marker per batch for ordinary observers. Only allocate the
      // second view when a batch has per-row changes for live subscribers.
      let summary: Change[] | undefined
      const emit = (change: Change, batch?: Change) => {
        if (batch) {
          summary ??= changes.slice()
          if (summary.at(-1) !== batch) summary.push(batch)
        } else summary?.push(change)
        changes.push(change)
        if (!remote && this.hooks.size) for (const hook of this.hooks) hook(tx, change, fail)
      }
      // Explicit commit can suppress rollback for still-pending constraint errors.
      // Keep automatic commit and surface the first failing request across engines.
      tx.onerror = (event) => {
        error ??= (event.target as IDBRequest).error
      }
      tx.onabort = () => {
        // Reclaim only our own last reservation. Never rewind a later writer.
        if (prediction && hint.value === prediction) hint.value = (revision || prediction) - 1
        this.report('abort', names.join(','))
        reject(error ?? tx.error ?? new DOMException('Aborted', 'AbortError'))
      }
      tx.oncomplete = () => {
        resolve(resultRequest ? resultRequest.result : result)
        if (start) this.report('commit', names.join(','), performance.now() - start)
        if (changes.length) {
          // A later write may already have reserved the next number.
          if (hint.value === prediction || hint.value < revision) hint.value = revision
          hint.stale = !!prediction && prediction !== revision
          this.broadcast({ revision, changes: summary ?? changes }, summary && { revision, changes })
        }
      }
      const next = (value?: any, pending?: IDBRequest) => {
        try {
          // A queued command has already issued all its requests. IndexedDB
          // runs them in order, including a following read of a pending put.
          // Drain iteratively so large explicit transactions cannot overflow.
          while (index < commands.length) {
            if (commands[index++](tx, next, emit, fail, serial) !== queued) {
              if (rowFirst && !clock && !error) clock = internal.get('revision')
              return
            }
            value = pending = undefined
          }
          result = value
          resultRequest = pending
          if (!changes.length) return
          const req = clock ?? internal.get('revision')
          // The revision may already be available by the time the updater runs.
          if (req.readyState === 'done') {
            internal.put((revision = (req.result ?? 0) + 1), 'revision')
            return
          }
          // Queue a tentative revision alongside the row when possible.
          // Correct a stale guess before commit.
          prediction = predict ? ++hint.value : 0
          if (prediction) internal.put(prediction, 'revision')
          req.onsuccess = () => {
            try {
              revision = (req.result ?? 0) + 1
              if (prediction !== revision) internal.put(revision, 'revision')
            } catch (e) {
              fail(e)
            }
          }
        } catch (e) {
          fail(e)
        }
      }
      next()
    })
  }
  transaction<N extends keyof S & string>(
    names: readonly N[],
    callback: (tx: { [K in N]: Commands<S[K]> }) => void,
  ) {
    const commands: Command[] = [],
      scope: Scope = Object.create(null)
    try {
      for (const name of names) {
        const store = new Store(this, name, commands)
        const methods = ['put', 'add', 'delete', 'clear', 'update', 'bulkPut', 'bulkDelete'] as const
        scope[name] = Object.fromEntries(
          methods.map((k) => [k, store[k].bind(store)]),
        ) as unknown as Scope[string]
      }
      synchronous(callback(scope as any))
      Object.freeze(commands)
    } catch (e) {
      return Promise.reject(e)
    }
    return this.run<void>([...names], commands)
  }
}
export function database<S extends Spec>(name: string, options: Config<S>) {
  return new Database<S>(name, options) as Database<S> & { [K in keyof S]: StoreOf<S[K]> }
}
type Filters<T, F extends Field<T>> = Partial<Pick<T, F>>
type Bounds = { field: string; low?: Key; high?: Key; openLow?: boolean; openHigh?: boolean }
type Settings = {
  equal?: Record<string, any>
  ranges?: Bounds[]
  order?: string
  desc?: boolean
  limit?: number
  scan?: boolean
}
export type Cursor = { key: Key; primaryKey: Key }
export type Page<T> = { rows: T[]; cursor?: Cursor }
const cmp = (a: Key, b: Key) => indexedDB.cmp(a, b)
const warnings = new WeakMap<Database, Set<string>>()
function valid(key: Key) {
  if (key == null) return false
  try {
    return typeof key === 'string' || (typeof key === 'number' ? !Number.isNaN(key) : !cmp(key, key))
  } catch {
    return false
  }
}
function after(key: Key): Key {
  if (typeof key === 'string') return key + '\0'
  if (Array.isArray(key)) return [...key, -Infinity]
  if (key instanceof Date) return +key === 8640000000000000 ? '' : new Date(+key + 1)
  if (typeof key === 'number') {
    if (key === Infinity) return new Date(-8640000000000000)
    if (!key) return Number.MIN_VALUE
    const bits = new DataView(new ArrayBuffer(8))
    bits.setFloat64(0, key)
    bits.setBigUint64(0, bits.getBigUint64(0) + (key < 0 ? -1n : 1n))
    return bits.getFloat64(0)
  }
  const bytes = ArrayBuffer.isView(key)
    ? new Uint8Array(key.buffer, key.byteOffset, key.byteLength)
    : new Uint8Array(key)
  const copy = new Uint8Array(bytes.length + 1)
  copy.set(bytes)
  return copy
}
function plan(def: Definition, s: Settings) {
  const equal = s.equal ?? {},
    filters = Object.keys(equal),
    intervals = s.ranges ?? [],
    order = s.order
  // Primary-key ranges need no secondary index candidates.
  const primary = [def.key]
  const candidates = [primary]
  if (filters.length || intervals.some((r) => r.field !== def.key) || (order && order !== def.key))
    for (const index of def.indexes) candidates.push(index.fields)
  let best = -1,
    spare = 0,
    fields = primary,
    prefix: Key[] = [],
    bounded: Bounds | undefined,
    sort = !!order
  for (const path of candidates) {
    const keys: Key[] = []
    for (const key of path) {
      if (!Object.hasOwn(equal, key)) break
      keys.push(equal[key])
    }
    const next = path[keys.length],
      range = intervals.find((r) => r.field === next)
    // Equal index keys are ordered by primary key.
    const ordered = !order || order === (next ?? def.key) || Object.hasOwn(equal, order)
    // A compound prefix is a contiguous interval of compound keys.
    // Only fully populated records participate in compound indexes.
    if (!keys.length && !range && (order ? order !== next : filters.length || intervals.length))
      continue
    if (!ordered && !s.scan) continue
    const score = keys.length * 8 + (range ? 4 : 0) + (ordered ? 2 : 0) + Number(path[0] === def.key)
    // Rows without the rest of the fields are missing from this index. Prefer the one with the
    // fewest of them, whatever the declaration order.
    const rest = path.length - keys.length - (range ? 1 : 0)
    if (score > best || (score === best && rest < spare)) {
      best = score
      spare = rest
      fields = path
      prefix = keys
      bounded = range
      sort = !ordered
    }
  }
  const scan = best < 0 || sort
  const index = fields === primary ? null : fields.join('+')
  const used = fields.slice(0, prefix.length)
  const remaining = filters.filter((k) => !used.includes(k))
  for (const range of intervals) {
    if (range !== bounded) remaining.push(range.field)
    filters.push(range.field)
  }
  const suggestions: string[][] = []
  if (scan || remaining.length) {
    if (order) filters.push(order)
    suggestions.push([...new Set(filters)])
    if (scan && !s.scan) throw Error('Call scan() or add index ' + suggestions[0].join('+'))
  }
  const interval = { prefix, ...bounded }
  return {
    index,
    fields,
    interval,
    direction: s.desc ? ('prev' as const) : ('next' as const),
    strategy: scan ? 'scan' : index ? 'index' : 'primary',
    remaining,
    // A row needs all of these to be found, although the query does not filter on them.
    requires: index ? fields.slice(fields.length - spare) : [],
    suggestions,
    sort,
  }
}
type Plan = ReturnType<typeof plan>
function bounds(p: Plan) {
  const { prefix, low, high, openLow, openHigh } = p.interval
  if (p.fields.length === prefix.length) {
    const key = prefix.length === 1 ? prefix[0] : prefix
    // Firefox ignores 'prev' on index.getAllRecords with only(key).
    return IDBKeyRange.bound(key, key)
  }
  if (p.fields.length === 1)
    return low === undefined
      ? high === undefined
        ? undefined
        : IDBKeyRange.upperBound(high, openHigh)
      : high === undefined
        ? IDBKeyRange.lowerBound(low, openLow)
        : IDBKeyRange.bound(low, high, openLow, openHigh)
  // For a partial compound bound advance the final constrained component,
  // excluding every possible suffix on the far side of the interval.
  const partial = p.fields.length > prefix.length + 1
  const start = low === undefined ? prefix : [...prefix, partial && openLow ? after(low) : low]
  if (high === undefined && !prefix.length) return IDBKeyRange.lowerBound(start)
  const end =
    high === undefined
      ? [...prefix.slice(0, -1), after(prefix.at(-1)!)]
      : [...prefix, partial && !openHigh ? after(high) : high]
  // A partial endpoint is shorter than any stored key, so it can stay closed.
  return IDBKeyRange.bound(start, end, !partial && openLow, !partial && openHigh)
}
function matches(s: Settings, row: any) {
  try {
    for (const k in s.equal) {
      if (Object.hasOwn(s.equal, k) && cmp(row[k], s.equal[k])) return false
    }
    for (const r of s.ranges ?? [])
      if (
        (r.low === undefined && r.high === undefined && !valid(row[r.field])) ||
        (r.low !== undefined && cmp(row[r.field], r.low) < Number(!!r.openLow)) ||
        (r.high !== undefined && cmp(row[r.field], r.high) > -Number(!!r.openHigh))
      )
        return false
    return true
  } catch {
    return false
  }
}
export class Query<T, P extends Field<T>, F extends Field<T>> {
  constructor(
    readonly db: Database,
    readonly name: string,
    readonly settings: Settings = {},
  ) {}
  get definition(): Definition {
    return this.db.options.tables[this.name]
  }
  private with(patch: Settings) {
    return new Query<T, P, F>(this.db, this.name, { ...this.settings, ...patch })
  }
  where(equal: Filters<T, F>) {
    return this.with({ equal: { ...this.settings.equal, ...equal } })
  }
  between<K extends F>(
    field: K,
    low?: T[K],
    high?: T[K],
    options: { openLow?: boolean; openHigh?: boolean } = {},
  ) {
    const range = { field, low: low as Key, high: high as Key, ...options }
    return this.with({ ranges: [...(this.settings.ranges ?? []), range] })
  }
  orderBy(field: F, direction: 'asc' | 'desc' = 'asc') {
    return this.with({ order: field, desc: direction === 'desc' })
  }
  limit(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 0xffffffff)
      throw RangeError('Invalid limit')
    return this.with({ limit })
  }
  scan() {
    return this.with({ scan: true })
  }
  explain() {
    const p = plan(this.definition, this.settings)
    if (this.db.diagnostics.size && p.requires.length) {
      const seen = warnings.get(this.db) ?? new Set<string>()
      const key = JSON.stringify([this.name, p.index])
      if (!seen.has(key)) {
        warnings.set(this.db, seen.add(key))
        this.db.report('requires', this.name + ' ' + p.index + ' requires ' + p.requires)
      }
    }
    return p
  }
  private orderPlan?: Plan
  matches(row: T) {
    if (!matches(this.settings, row)) return false
    // Rows with incomplete compound keys do not participate in the native index.
    const p = (this.orderPlan ??= this.explain())
    return !p.index || p.fields.every((field) => valid((row as any)[field]))
  }
  compare(a: T, b: T) {
    const p = (this.orderPlan ??= this.explain()),
      fields = p.sort ? [this.settings.order!] : p.fields
    for (let i = 0; i <= fields.length; i++) {
      const field = fields[i] ?? this.definition.key
      const x = (a as any)[field],
        y = (b as any)[field]
      if (x === y) continue
      if (p.sort) {
        const left = valid(x),
          right = valid(y)
        if (left !== right) return left ? -1 : 1
        if (!left) continue
      }
      const diff = typeof x === 'number' && typeof y === 'number' ? (x < y ? -1 : 1) : cmp(x, y)
      if (diff) return this.settings.desc ? -diff : diff
    }
    return 0
  }
  private execute(cursor?: Cursor, page = false, count = false, signal?: AbortSignal) {
    return this.db.read<Page<T> & { total: number }>(this.name, (store, done, fail) => {
      signal?.throwIfAborted()
      const s = this.settings,
        p = this.explain(),
        rows: T[] = []
      if (page && p.sort) throw Error('Cursor pagination requires indexed ordering')
      let empty = false,
        lower: Key | undefined,
        upper: Key | undefined
      for (const r of s.ranges ?? []) {
        // Validate residual bounds too, even if another interval is empty.
        const { low = -Infinity, high = low } = r
        const open = r.low !== undefined && r.high !== undefined && (r.openLow || r.openHigh)
        if (cmp(low, high) >= (open ? 0 : 1)) empty = true
        // Within one index key, the intersection of primary key ranges is contiguous.
        if (
          p.index &&
          p.interval.prefix.length === p.fields.length &&
          r.field === this.definition.key
        ) {
          if (r.low !== undefined && (lower === undefined || cmp(lower, low) < 0)) lower = low
          if (r.high !== undefined && (upper === undefined || cmp(upper, high) > 0)) upper = high
        }
      }
      if (empty) return done({ rows, total: 0 })
      const source = p.index ? store.index(p.index) : store
      const range = bounds(p),
        max = s.limit ?? (page ? 100 : Infinity)
      // A bounded first page needs one extra record to determine whether a cursor exists.
      // Resume through the cursor path to handle duplicates and deleted boundary rows.
      if (!cursor && !p.remaining.length && !p.sort) {
        if (count) {
          const r = source.count(range)
          r.onsuccess = () => done({ rows, total: r.result })
          return
        }
        if (!page && !s.desc) {
          const r = source.getAll(range, s.limit)
          r.onsuccess = () =>
            signal?.aborted ? fail(signal.reason) : done({ rows: r.result, total: r.result.length })
          return
        }
        if ((!page || max < 0xffffffff) && typeof (source as any).getAllRecords === 'function') {
          const r = (source as any).getAllRecords({
            query: range,
            direction: p.direction,
            count: page ? max + 1 : s.limit,
          })
          r.onsuccess = () => {
            if (signal?.aborted) return fail(signal.reason)
            const records = r.result
            const last = records.length > max ? records[max - 1] : undefined
            for (let i = 0; i < records.length && i < max; ++i) rows.push(records[i].value)
            done({
              rows,
              total: rows.length,
              cursor: last && { key: last.key, primaryKey: last.primaryKey },
            })
          }
          return
        }
      }
      const sign = s.desc ? -1 : 1,
        start = s.desc ? upper : lower,
        end = s.desc ? lower : upper,
        resume = !!cursor
      // Only a page cursor excludes its own row. matches() checks open bounds.
      if (!cursor && start !== undefined) cursor = { key: range!.lower, primaryKey: start }
      let total = 0,
        examined = 0,
        last: Cursor | undefined
      const finish = (cursor?: Cursor) =>
        done(
          { rows, total, cursor },
          this.db.diagnostics.size
            ? this.name + ' examined ' + examined + ' returned ' + Math.min(total, max)
            : undefined,
        )
      // Explicit, unindexed ordering needs the best k rows. Trim each
      // 2k window and sort unlimited scans just once at the end.
      const trim = () => {
        rows.sort((a, b) => this.compare(a, b))
        if (rows.length > max) rows.length = max
      }
      const request = source.openCursor(range, p.direction)
      request.onsuccess = () => {
        try {
          signal?.throwIfAborted()
          const c = request.result
          if (!c || (end !== undefined && sign * cmp(c.primaryKey, end) > 0)) {
            if (p.sort) trim()
            finish()
            return
          }
          if (cursor) {
            const delta = sign * cmp(c.key, cursor.key)
            if (delta < 0) {
              c.continue(cursor.key)
              return
            }
            const tie = cmp(c.primaryKey, cursor.primaryKey) * sign
            if (!delta && (tie < 0 || (!tie && resume))) {
              if (tie < 0 && p.index && c.continuePrimaryKey)
                c.continuePrimaryKey(cursor.key, cursor.primaryKey)
              else c.continue()
              return
            }
            cursor = undefined
          }
          const row = c.value
          examined++
          if (!p.remaining.length || matches(s, row)) {
            if (total >= max && !p.sort) {
              finish(last)
              return
            }
            total++
            if (!count) {
              rows.push(row)
              if (p.sort && rows.length === 2 * max) trim()
            }
            if (!p.sort && total === max) {
              if (!page) {
                finish()
                return
              }
              last = { key: c.key, primaryKey: c.primaryKey }
            }
          }
          c.continue()
        } catch (e) {
          fail(e)
        }
      }
    })
  }
  async page(cursor?: Cursor): Promise<Page<T>> {
    const { rows, cursor: next } = await this.execute(cursor, true)
    return { rows, cursor: next }
  }
  async toArray(signal?: AbortSignal) {
    return (await this.execute(undefined, false, false, signal)).rows
  }
  async first() {
    return (await this.limit(1).toArray())[0] as T | undefined
  }
  async count() {
    return Math.min(this.settings.limit ?? Infinity, (await this.execute(undefined, false, true)).total)
  }
}
type Input<T, P extends keyof T, A extends boolean> = A extends true
  ? Omit<T, P> & Partial<Pick<T, P>>
  : T
// Pass only plain scalar records across consecutive updates. A shallow copy
// matches the native read for these values. Accessors and nested values must
// go back through IndexedDB without an extra getter call or a shared reference.
function flatSnapshot<T>(row: T) {
  if (Object.getPrototypeOf(row) !== Object.prototype || Object.getOwnPropertySymbols(row).length)
    return
  for (const key of Object.keys(row as object)) {
    const d = Object.getOwnPropertyDescriptor(row, key)!
    if (!('value' in d) || (d.value !== null && typeof d.value === 'object')) return
  }
  return { ...row }
}
export class Store<T, P extends Field<T>, F extends Field<T>, A extends boolean> extends Query<
  T,
  P,
  F
> {
  constructor(
    db: Database,
    name: string,
    private commands?: Command[],
  ) {
    super(db, name)
  }
  private submit<R>(cmd: Command): Promise<R> {
    if (this.commands) {
      this.commands.push(cmd)
      return undefined as any
    }
    return this.db.run<R>([this.name], [cmd])
  }
  get(key: T[P]) {
    return this.db.read<T | undefined>(this.name, (s, done) => {
      const r = s.get(key as Key)
      r.onsuccess = () => done(r.result)
    })
  }
  getMany(keys: readonly T[P][]): Promise<(T | undefined)[]> {
    if (!keys.length) return Promise.resolve([])
    const list = keys.slice() as Key[]
    return this.db.read(this.name, (store, done, fail) => {
      const direct = () => {
        // Frame-limited pages need to issue one request per success. Convert
        // mutable keys once before yielding, with the native validation rules.
        const result: any[] = list
        if (schedule(store.transaction, list.length - 1)?.streak === 2) {
          const keys = list.map((key) => IDBKeyRange.only(key))
          let i = 0
          const next = () => {
            try {
              while (i < keys.length && !(i in keys)) result[i++] = undefined
              if (i === keys.length) return done(result)
              const request = store.get(keys[i])
              request.onsuccess = () => {
                result[i++] = request.result
                next()
              }
            } catch (error) {
              fail(error)
            }
          }
          return next()
        }
        // Requests finish in issue order. Reuse the private copy and attach
        // only one completion handler, including for duplicate keys and holes.
        let last: IDBRequest | undefined
        for (let i = 0; i < result.length; i++) if (i in result) result[i] = last = store.get(result[i])
        const finish = () => {
          for (let i = 0; i < result.length; i++) result[i] = result[i]?.result
          done(result)
        }
        if (last) last.onsuccess = finish
        else finish()
      }
      const first = list[0],
        last = list[list.length - 1]
      if (
        list.length < 4 ||
        typeof first !== 'number' ||
        typeof last !== 'number' ||
        this.definition.key.includes('.')
      )
        return direct()
      const step = last > first ? 1 : -1
      for (let i = 0; i < list.length; ++i)
        if (!Number.isSafeInteger(list[i]) || list[i] !== first + i * step) return direct()
      const r = store.getAll(
        IDBKeyRange.bound(Math.min(first, last), Math.max(first, last)),
        list.length,
      )
      r.onsuccess = () => {
        try {
          const rows = r.result
          const result = Array<T | undefined>(list.length).fill(undefined)
          for (const row of rows) {
            const key = row[this.definition.key]
            // Other numeric keys can occupy positions inside the range. Repeat
            // exact lookups in this snapshot if the bounded read was truncated.
            if (!Number.isSafeInteger(key)) {
              if (rows.length === list.length) return direct()
              continue
            }
            result[(key - first) * step] = row
          }
          done(result)
        } catch (error) {
          fail(error)
        }
      }
    })
  }
  has(key: T[P]) {
    return this.db.read<boolean>(this.name, (s, done) => {
      const r = s.getKey(key as Key)
      r.onsuccess = () => done(r.result !== undefined)
    })
  }
  private write<R = T[P]>(
    method: 'add' | 'put' | 'delete' | 'clear',
    values: readonly any[],
    batch = false,
  ) {
    return this.submit<R>((tx, next, emit, fail, serial) => {
      const count = values.length
      if (!count) return queued
      const table = this.name,
        store = tx.objectStore(table)
      // Local observers need keys for incremental patches. Hooks need every change.
      // Across contexts only table names are published, irrespective of batch size.
      const hooks = this.db.hooks.size
      const detailed = hooks || (count <= 64 && peers.has(this.db.name))
      const probe = this.commands ? undefined : schedule(tx, count)
      if (!detailed) {
        // No observer needs keys. The native request owns the snapshot and result.
        emit({ table })
        if (!batch && !serial) {
          const request = method === 'clear' ? store.clear() : store[method](values[0])
          return this.commands ? queued : next(undefined, request)
        }
      }
      const group = batch && !hooks && detailed ? { table } : undefined
      const deleted = method === 'delete' || method === 'clear'
      const split = !serial && probe?.remaining && count > 8 ? 6 : 0
      const wait = serial || split || hooks
      if (detailed || split || (serial && count > 1)) {
        values =
          method === 'delete'
            ? values.map((key) => IDBKeyRange.only(key).lower)
            : snapshot(this.db, table, values)
      }
      // Native requests are ordered. Only hooks and deferred windows need
      // to wait for success before issuing the next group of requests.
      let last: IDBRequest | undefined
      const send = (start: number) => {
        const end = serial ? start + 1 : !start && split ? split : count
        for (let i = start; i < end; ++i) {
          const value = values[i]
          const req = method === 'clear' ? store.clear() : store[method](value)
          last = req
          const entry: Change | undefined = detailed
            ? {
                table,
                key: method === 'delete' ? value : undefined,
                deleted,
                known: method === 'add',
                value: deleted ? undefined : value,
              }
            : undefined
          // Reserve the slot now and fill generated keys before publication.
          if (entry && !hooks) emit(entry, group)
          const resume = wait && i + 1 === end
          if (!resume && !(entry && (hooks || !deleted))) continue
          req.onsuccess = () => {
            try {
              if (entry) {
                if (!deleted) {
                  entry.key = req.result
                  if (this.definition.auto) entry.value = { ...value, [this.definition.key]: entry.key }
                }
                if (hooks) emit(entry)
              }
              if (!resume) return
              if (end === count) next(batch ? undefined : req.result)
              else {
                if (split === end) serial = probe!.streak === 2
                send(end)
              }
            } catch (error) {
              fail(error)
            }
          }
        }
      }
      send(0)
      if (!wait) return this.commands || batch ? queued : next(undefined, last)
    })
  }
  put(value: Input<T, P, A>) {
    return this.write('put', [value])
  }
  add(value: Input<T, P, A>) {
    return this.write('add', [value])
  }
  delete(key: T[P]) {
    return this.write<void>('delete', [key])
  }
  clear() {
    return this.write<void>('clear', [undefined])
  }
  update(key: T[P], change: (row: T) => T | null | undefined) {
    const command: UpdateCommand<T> = (tx, next, emit, fail, serial) => {
      const store = tx.objectStore(this.name)
      const apply = (row: T | undefined, cursor?: IDBCursorWithValue | null) => {
        try {
          if (row === undefined) return next()
          const observed = this.db.hooks.size || peers.has(this.db.name)
          const old = observed ? structuredClone(row) : undefined
          const changed = change(row)
          // The callback may have mutated its input. Recover the stored value in this transaction.
          if (changed === undefined)
            return next(old, observed || this.commands ? undefined : store.get(key as Key))
          let value: T | undefined = changed ?? undefined
          synchronous(value)
          if (value !== undefined) {
            if (this.db.hooks.size) value = snapshot(this.db, this.name, [value])[0] as T
            const id = (value as any)[this.definition.key]
            if (id !== key && cmp(id, key as Key)) throw Error('Cannot change primary key')
          }
          // Check descriptors before IndexedDB can invoke a getter that
          // changes the object. Only scalar data properties can be copied.
          const copy =
            !observed && command.following && value !== undefined ? flatSnapshot(value) : undefined
          const write =
            value === undefined
              ? cursor
                ? cursor.delete()
                : store.delete(key as Key)
              : cursor
                ? cursor.update(value)
                : store.put(value)
          const entry: Change = observed
            ? {
                table: this.name,
                key: key as Key,
                old,
                value,
                known: true,
                deleted: value === undefined,
              }
            : { table: this.name }
          // No success callback or retained row for an ordinary point update.
          // The outer promise still settles only at transaction completion.
          if (!serial && !copy && !this.db.hooks.size && !(observed && this.commands)) {
            emit(entry)
            next(value)
            return
          }
          write.onsuccess = () => {
            try {
              if (
                copy &&
                Object.hasOwn(copy, this.definition.key) &&
                (copy as Record<string, unknown>)[this.definition.key] === key
              )
                command.following!.row = copy
              emit(entry)
              next(value)
            } catch (error) {
              fail(error)
            }
          }
        } catch (e) {
          fail(e)
        }
      }
      if (command.row !== undefined) {
        const row = command.row
        command.row = undefined
        apply(row)
        return
      }
      const req = serial ? store.openCursor(key as Key) : store.get(key as Key)
      if (!this.commands) schedule(tx, 1)
      req.onsuccess = () => (serial ? apply(req.result?.value, req.result) : apply(req.result))
    }
    command[updating] = this.name
    if (this.commands && (typeof key === 'string' || typeof key === 'number')) {
      const prior = this.commands.at(-1) as UpdateCommand<T> | undefined
      command.key = key
      if (prior?.[updating] === this.name && prior.key === key) prior.following = command
    }
    return this.submit<T | undefined>(command)
  }
  bulkPut(values: readonly Input<T, P, A>[]) {
    return this.write<void>('put', values, true)
  }
  bulkDelete(keys: readonly T[P][]) {
    return this.write<void>('delete', keys, true)
  }
}
