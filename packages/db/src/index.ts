import { cmp, guard, holdsBlob, inOrder, meta, quiet, synchronous, valid, webkit } from './internal.js'

type Key = IDBValidKey
export type Field<T> = {
  [P in keyof T]-?: NonNullable<T[P]> extends Key | readonly Key[] ? P : never
}[keyof T] &
  string
type ArrayField<T> = {
  [P in keyof T]-?: NonNullable<T[P]> extends readonly Key[] ? P : never
}[keyof T] &
  string
type Definition = {
  key: string
  auto: boolean
  indexes: { fields: string[]; unique: boolean; multi?: boolean }[]
}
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
  M extends string = never,
> implements Definition {
  declare readonly types: [T, P, F, A] & ([M] extends [never] ? unknown : { multi: M })
  constructor(
    readonly key: P,
    readonly auto: boolean,
    readonly indexes: Definition['indexes'] = [],
  ) {}
  index<I extends Exclude<ArrayField<T>, F>>(
    path: I,
    options: { multi: true; unique?: boolean },
  ): Schema<T, P, F | (I & Field<T>), A, M | I>
  index<I extends Exclude<Field<T>, M>>(
    path: I | readonly [I, ...I[]],
    options?: { unique?: boolean; multi?: false },
  ): Schema<T, P, F | I, A, M>
  index(
    path: string | readonly string[],
    options: { unique?: boolean; multi?: boolean } = {},
  ): Definition {
    const fields = typeof path === 'string' ? [path] : [...path]
    if (
      (options.multi && (typeof path !== 'string' || path === this.key)) ||
      this.indexes.some((i) => (options.multi || i.multi) && fields.some((k) => i.fields.includes(k)))
    )
      throw Error('No multi-entry primary key or compound index')
    const name = fields.join('+')
    if (
      fields.some((k) => !k || k.includes('+')) ||
      this.indexes.some((i) => i.fields.join('+') === name)
    )
      throw Error('Invalid or duplicate index')
    return new Schema<T, P, F, A>(this.key, this.auto, [
      ...this.indexes,
      { fields, unique: !!options.unique, multi: !!options.multi },
    ])
  }
}
type Spec = Record<string, Definition & { types: [any, any, any, any] }>
type StoreOf<S extends Spec[string], Mode extends Access = 'db'> = S['types'] extends [
  infer T,
  infer P extends string,
  infer F extends string,
  infer A extends boolean,
]
  ? Store<
      T,
      P & Field<T>,
      F & Field<T>,
      A,
      S['types'] extends { multi: infer M extends string } ? M : never,
      Mode
    >
  : never
type ModeOption = 'readonly' | 'readwrite'
type Access = 'db' | ModeOption
const writers = [
  'put',
  'add',
  'delete',
  'update',
  'clear',
  'bulkPut',
  'bulkDelete',
  'updateAll',
  'deleteAll',
] as const
type Write = (typeof writers)[number]
type QueryWrite = 'updateAll' | 'deleteAll'
type WriteResult<R, Mode> = Mode extends 'db' ? Promise<R> : PromiseLike<R>
export type Transaction<S extends Spec, N extends keyof S, Mode extends ModeOption = 'readwrite'> = {
  [K in N]: Omit<StoreOf<S[K], Mode>, 'db' | (Mode extends 'readonly' ? Write : never)>
}
type Config<S extends Spec> = {
  version: number
  tables: S & {
    [
      K in keyof S as K extends keyof Database | 'then' | `$${string}` ? K : never
    ]: 'Reserved table name'
  }
  blocked?: (event: IDBVersionChangeEvent) => void
  versionchange?: (event: IDBVersionChangeEvent) => void
  migrations?: Record<number, (tx: IDBTransaction) => void>
  migrateOnCreate?: boolean
  drop?: string[]
  // Chain requests always or never instead of timing the page.
  serial?: boolean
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
// Keeps one result up to date from the commits on this page.
export type Follower<T> = {
  // The result and the revision of the snapshot that it was read from.
  read(signal?: AbortSignal): Promise<{ data: T; revision: number }>
  // The result after the changes of one commit, or undefined if it has to be read again.
  apply(changes: Change[], revision: number): T | Promise<T | undefined> | undefined
}
type Command = (
  tx: IDBTransaction,
  next: (value?: any, pending?: IDBRequest) => void,
  emit: (change: Change, batch?: Change) => void,
  fail: (e: unknown) => void,
  serial: boolean,
) => unknown
type Job = Command & {
  finished?: Promise<unknown>
  request?: IDBRequest
  value?: unknown
  resolve?: (v: unknown) => void
  reject?: (e: unknown) => void
  promise?: Promise<unknown>
  failed?: { error: unknown }
  done?: boolean
}
type Queue = Job[] & {
  finished?: Promise<unknown>
  active?: boolean
  readonly?: boolean
  result?: unknown
  failure?: { error: unknown }
  resume?: () => void
}
function result(job: Job) {
  return job.request ? job.request.result : job.value
}
// A queued write has no promise until its result is consumed.
type Ticket = { job: Job; then: typeof listen }
function listen(this: Ticket, yes: (value: unknown) => unknown, no: (e: unknown) => unknown) {
  const { job } = this
  // A pipelined write can be consumed while its native request is still pending.
  if (job.finished) return job.finished.then(() => result(job)).then(yes, no)
  return (job.promise ??= new Promise((resolve, reject) => {
    if (job.failed) reject(job.failed.error)
    else if (job.done) resolve(result(job))
    else {
      job.resolve = resolve
      job.reject = reject
    }
  })).then(yes, no)
}
function failQueue(q: Queue, error: unknown) {
  if (q.active === undefined) return
  q.active = false
  q.resume = undefined
  q.failure ??= { error }
  for (const job of q) {
    job.reject?.(error)
    if (!job.done) job.failed = q.failure
  }
}
type Listener = (commit: Commit) => void
// Report what a listener throws like any uncaught error. It must not stop the other listeners
// or the work that notifies them.
function call<T>(fn: (event: T) => void, event: T) {
  try {
    fn(event)
  } catch (error) {
    queueMicrotask(() => {
      throw error
    })
  }
}

const releasePublisher = Symbol()
const revisionHint = Symbol()
// Adjacent writers share only a clock hint and a send-only channel.
// Neither holds a database connection, listener or application record.
type ClockHint = { name: string; value: number; stale?: boolean; sender?: BroadcastChannel }
let recent: ClockHint | undefined
const queued = Symbol()
const updating = Symbol()
type UpdateCommand<T> = Job & {
  [updating]?: string
  key?: unknown
  following?: UpdateCommand<T>
  row?: T
}
// Event dispatch is a property of the page. Reuse the observed gaps and the answer across
// databases in that page without carrying timing state to a different document.
type Dispatch = { remaining: number; slow: number; serial: boolean; due: number; pause: number }
const dispatchers = new WeakMap<Document, Dispatch>()
function schedule(db: Database, tx?: IDBTransaction, gaps = 0) {
  if (typeof document === 'undefined' || db.options.serial !== undefined) return
  let probe = dispatchers.get(document)
  if (!probe)
    dispatchers.set(document, (probe = { remaining: 6, slow: 0, serial: false, due: 0, pause: 0 }))
  // Watch only the first few gaps. Two frame-sized delays among them ask for a check.
  // A check that is due comes first, so that its own requests are not watched.
  if (!tx || !probe.remaining || !gaps || unsettled(probe)) return probe
  let first: number | undefined
  const measure = () => {
    const now = performance.now()
    if (first !== undefined) {
      if (probe.remaining) {
        probe.remaining--
        if (now - first >= 8 && ++probe.slow > 1) {
          probe.remaining = probe.slow = 0
          probe.due = -1
        }
      }
      if (!--gaps || !probe.remaining) tx.removeEventListener('success', measure, true)
    }
    first = now
  }
  tx.addEventListener('success', measure, true)
  return probe
}
// Those gaps also include large values, hooks and other work on the page. Chain requests only
// while requests that carry no value and run no handler of ours still arrive a frame apart.
const unsettled = (probe?: Dispatch) => !!probe?.due && performance.now() >= probe.due
function calibrate(
  probe: Dispatch,
  store: IDBObjectStore,
  then: () => void,
  fail: (e: unknown) => void,
) {
  const done = () => {
    try {
      then()
    } catch (e) {
      fail(e)
    }
  }
  // A transaction queued behind another check gets that answer for this one request.
  store.getKey(0).onsuccess = () => {
    if (!unsettled(probe)) return done()
    const ask = () => {
      let last = performance.now(),
        slow = 0
      for (let i = 0; i < 3; i++)
        store.getKey(0).onsuccess = () => {
          const now = performance.now()
          // A late first result counts 1 and each later gap 2. A page that hands out one
          // result per frame reaches 4 and a page that answers at once stays at 0.
          if (now - last >= 8) slow += i ? 2 : 1
          last = now
          if (i < 2) return
          const serial = slow > 3
          // Anything in between is no answer: the page was busy, or two results of a
          // frame-limited page arrived together. The first check of a page asks once more.
          if (slow && !serial && !probe.pause) return ((probe.pause = 500), ask())
          // No answer is final. Chaining is confirmed every ten seconds. Anything else is asked
          // again after a second, then half as often.
          probe.due = now + (probe.pause = serial ? 1e4 : Math.min(2 * probe.pause || 1e3, 1e4))
          if (serial || !slow) {
            // The gaps right after chaining stops show at once whether that was a mistake.
            probe.remaining = probe.serial && !slow ? 6 : 0
            probe.serial = serial
          }
          done()
        }
    }
    ask()
  }
}
let sender: number | string | undefined
function originId() {
  return (sender ??=
    typeof crypto === 'undefined'
      ? Math.random()
      : crypto.getRandomValues(new Uint32Array(4)).join('-'))
}
type Receiver = ((summary: Commit, detail?: Commit) => void) & { old?: boolean }
const peers = new Map<string, Set<Receiver>>()
// Totals on this page follow each change by its difference. A small write then also reads the
// rows that it replaces.
const compared = (name: string) => Array.from(peers.get(name) ?? []).some((peer) => peer.old)
// Browsers do not say which row or field they could not store. Look for it once a write fails.
function unstorable(error: unknown, table: string, rows: readonly unknown[]) {
  if ((error as DOMException)?.name !== 'DataCloneError') return error
  const seen = new Set<unknown>()
  const broken = (value: unknown) => {
    try {
      structuredClone(value)
    } catch {
      return !seen.has(value) && seen.add(value)
    }
  }
  let value: any = rows.length > 1 ? rows : rows[0],
    path = table
  if (!broken(value)) return error
  try {
    for (let key: string | undefined; value && typeof value === 'object'; value = value[key]) {
      key = Object.keys(value).find((k) => broken(value[k]))
      if (key === undefined) break
      path += Array.isArray(value) ? '[' + key + ']' : '.' + key
    }
  } catch {
    // Not even its keys can be read, as with a revoked proxy.
  }
  return new DOMException(
    `${path === table ? path + ' row' : path} cannot be stored. Use plain data instead of functions or reactive proxies. ${(error as DOMException).message}`,
    'DataCloneError',
  )
}
type WriteTarget = { db: Database; name: string; definition: Definition }
// A hook may be able to diagnose a bad field even when cloning fails before its first call.
function snapshot<T>(target: WriteTarget, values: readonly T[]) {
  try {
    return structuredClone(values)
  } catch (error) {
    if ((error as DOMException)?.name === 'DataCloneError')
      for (const hook of target.db.hooks)
        (hook as { cloneError?: (table: string, values: readonly unknown[]) => void }).cloneError?.(
          target.name,
          values,
        )
    throw unstorable(error, target.name, values)
  }
}
function addIndex(store: IDBObjectStore, index: Definition['indexes'][number]) {
  const { fields, unique, multi } = index
  store.createIndex(fields.join('+'), fields.length === 1 ? fields[0] : fields, {
    unique,
    multiEntry: multi,
  })
}

function createStore(db: IDBDatabase, name: string, def: Definition) {
  const store = db.createObjectStore(name, { keyPath: def.key, autoIncrement: def.auto })
  for (const index of def.indexes) addIndex(store, index)
}
// Say which change to the declaration solves the problem.
const raise = ({ version }: { version: number }) => 'Set version: ' + (version + 1) + ' or higher'
// With `keep`, leave what the migrations may still read and report whether anything is left to drop.
function schema(db: IDBDatabase, options: Config<any>, upgrade?: IDBTransaction, keep = false) {
  const { tables, drop } = options
  let kept = false
  const requireDrop = (name: string, problem: string, effect: string) => {
    if (!upgrade || !drop?.includes(name))
      throw Error(
        `${problem}. ${upgrade ? 'Add' : raise(options) + ' and add'} drop: ['${name}'] to ${effect}`,
      )
  }
  const stores = db.objectStoreNames
  if (!stores.contains(meta)) {
    if (!upgrade)
      throw Error(
        'Missing metadata. Other code created the database ' + db.name + '. ' + raise(options),
      )
    db.createObjectStore(meta)
  }
  const names = Object.keys(tables)
  // A same-version reopen checks each expected store below. Only a surplus
  // or an upgrade needs a second pass for undeclared stores.
  if (upgrade || stores.length > names.length + 1)
    for (const name of Array.from(stores)) {
      if (name !== meta && !Object.hasOwn(tables, name)) {
        requireDrop(name, 'Table ' + name + ' exists but is not declared', 'delete it with its rows')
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
      requireDrop(
        name,
        'The primary key of ' + name + ' changed',
        'recreate the table without its rows',
      )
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
          index.multiEntry === !!item.multi &&
          (typeof path === 'string'
            ? fields.length === 1 && fields[0] === path
            : fields.length > 1 &&
              path.length === fields.length &&
              path.every((v, i) => v === fields[i]))
        )
          continue
        requireDrop(
          name + '.' + key,
          'The options of index ' + name + '.' + key + ' changed',
          'rebuild it',
        )
        store.deleteIndex(key)
      }
      if (!upgrade)
        throw Error('Missing index ' + name + '.' + key + ' in ' + db.name + '. ' + raise(options))
      addIndex(store, item)
    }
    // Use the current names after an upgrade has created or replaced indexes.
    if (store.indexNames.length > def.indexes.length)
      for (const key of Array.from(store.indexNames))
        if (!def.indexes.some((i) => i.fields.join('+') === key)) {
          requireDrop(
            name + '.' + key,
            'Index ' + name + '.' + key + ' exists but is not declared',
            'remove it',
          )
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
  private $connection?: Promise<IDBDatabase>
  private $pending?: Map<string, IDBTransaction>
  private $channel?: BroadcastChannel
  // A scheduling hint only. The persisted value inside each transaction wins.
  private [revisionHint]: ClockHint
  private $listeners?: Map<Listener, { detailed?: boolean; old?: boolean }>
  private $serial = false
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
    if (!this.$connection) {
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
          const reset = () => this.$forget(pending)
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
            const missing = Object.keys(this.options.tables).filter(
              (name) => !db.objectStoreNames.contains(name),
            )
            reject(
              (e as DOMException)?.name === 'NotFoundError'
                ? Error('Missing table ' + missing + ' in ' + this.name + '. ' + raise(this.options))
                : e,
            )
          }
        }
      })
      this.$connection = pending
      pending.catch(() => {
        if (this.$connection === pending) this.$connection = undefined
      })
    }
    return this.$connection
  }
  private [releasePublisher]() {
    const hint = this[revisionHint]
    if (recent === hint) recent = undefined
    hint.sender?.close()
    hint.sender = undefined
  }
  // Operations that share a handle can find it closed one after another. Keep the next one.
  private $forget(connection: Promise<IDBDatabase>) {
    if (this.$connection !== connection) return
    this.$connection = undefined
    this[releasePublisher]()
    this.$pending?.clear()
  }
  close() {
    const connection = this.$connection
    connection?.then(
      (db) => db.close(),
      () => {},
    )
    if (connection) this.$forget(connection)
  }
  // WebKit closes a handle some time before its close event when it loses the database process,
  // and a handle that other code closes sends no event at all. Creating a transaction then
  // fails. Nothing of the operation has run yet, so start it once more on a new handle.
  private async $use<R>(
    start: (db: IDBDatabase) => Promise<R>,
    failed?: (error: unknown) => void,
  ): Promise<R> {
    for (let retry = true; ; retry = false) {
      const connection = this.open()
      try {
        return start(await connection)
      } catch (error) {
        if (!retry || (error as DOMException)?.name !== 'InvalidStateError') {
          failed?.(error)
          throw error
        }
        this.$forget(connection)
      }
    }
  }
  private $receive: Receiver = (summary, detail = summary) => {
    this.$listeners?.forEach((wants, fn) => call(fn, wants.detailed ? detail : summary))
  }
  observe(fn: Listener, options: { detailed?: boolean; old?: boolean } = {}) {
    const name = this.name
    const listeners = (this.$listeners ??= new Map())
    const track = () => (this.$receive.old = [...listeners.values()].some((wants) => wants.old))
    if (!listeners.size) {
      if (!peers.has(name)) peers.set(name, new Set())
      peers.get(name)!.add(this.$receive)
      if (typeof BroadcastChannel !== 'undefined') {
        this.$channel = new BroadcastChannel('quark:' + name)
        this.$channel.onmessage = (e) => {
          if (e.data.sender !== originId()) this.$receive(e.data)
        }
      }
    }
    listeners.set(fn, options)
    track()
    return () => {
      listeners.delete(fn)
      track()
      if (!listeners.size) {
        this.$channel?.close()
        this.$channel = undefined
        const group = peers.get(name)
        group?.delete(this.$receive)
        if (!group?.size) peers.delete(name)
      }
    }
  }
  private $broadcast(event: Commit, detail?: Commit) {
    const name = this.name
    // One delivery per local listener. Cross-context messages contain no records.
    peers.get(name)?.forEach((fn) => fn(event, detail))
    if (typeof BroadcastChannel !== 'undefined') {
      const hint = this[revisionHint]
      let channel = this.$channel ?? hint.sender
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
      if (!this.$connection) this[releasePublisher]()
    }
  }
  refresh(...tables: string[]) {
    this.$broadcast({
      revision: 0,
      changes: (tables.length ? tables : Object.keys(this.options.tables)).map((table) => ({ table })),
    })
  }
  report(type: string, detail: string, ms?: number) {
    for (const fn of this.diagnostics) call(fn, { type, detail, ms })
  }
  read<R>(
    name: string,
    work: (
      store: IDBObjectStore,
      done: (value: R, detail?: string) => void,
      fail: (err: unknown) => void,
    ) => void,
  ): Promise<R> {
    return this.$use((db) => {
      const pending = (this.$pending ??= new Map())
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
    })
  }
  metadata<R = unknown>(key: Key) {
    return this.read<R | undefined>(meta, (s, done) => {
      const req = s.get(key)
      req.onsuccess = () => done(req.result)
    })
  }
  run<R>(names: string[], commands: Command[], remote = false): Promise<R> {
    return this.$use(
      (db) => this.$run(db, names, commands, remote),
      (error) => failQueue(commands, error),
    )
  }
  private $run<R>(db: IDBDatabase, names: string[], commands: Command[], remote: boolean) {
    const q = commands as Queue
    const tx = q.readonly ? db.transaction(names) : db.transaction([...names, meta], 'readwrite')
    if (this.$pending?.size) this.$pending.clear()
    const start = this.diagnostics.size ? performance.now() : 0
    return new Promise<R>((resolve, reject) => {
      const internal = tx.objectStore(q.readonly ? names[0] : meta),
        changes: Change[] = []
      const probe = schedule(this)
      const warm = recent === this[revisionHint]
      if (!warm && recent?.name === this.name) {
        this[releasePublisher]()
        this[revisionHint] = recent
      }
      const hint = this[revisionHint]
      if (this.$connection) recent = hint
      let serial = false,
        predict: unknown,
        rowFirst: unknown,
        clock: IDBRequest | undefined,
        asked = 0,
        slow = false
      let prediction = 0,
        index = 0,
        revision = 0,
        last: R,
        resultRequest: IDBRequest | undefined,
        failure: { error: unknown } | undefined
      const fail = (e: unknown) => {
        failure ??= { error: e }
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
        failure ??= { error: (event.target as IDBRequest).error }
      }
      tx.onabort = () => {
        // Reclaim only our own last reservation. Never rewind a later writer.
        if (prediction && hint.value === prediction) hint.value = (revision || prediction) - 1
        this.report('abort', names.join(','))
        const error = failure ? failure.error : (tx.error ?? new DOMException('Aborted', 'AbortError'))
        failQueue(q, error)
        reject(error)
      }
      tx.oncomplete = () => {
        if (q.active === undefined) resolve(resultRequest ? resultRequest.result : last)
        else {
          const value = q.result as Ticket
          resolve((value?.then === listen ? result(value.job) : value) as R)
        }
        if (start) this.report('commit', names.join(','), performance.now() - start)
        if (changes.length) {
          // A later write may already have reserved the next number.
          if (hint.value === prediction || hint.value < revision) hint.value = revision
          hint.stale = !!prediction && prediction !== revision
          this.$broadcast({ revision, changes: summary ?? changes }, summary && { revision, changes })
        }
      }
      let current: Job | undefined,
        checking = false
      const idle = () => fail(Error('Transaction idle. Only await tx operations. Keep timers outside'))
      const requestFailed = (e: unknown) => {
        if (q.resume && (e as DOMException)?.name === 'TransactionInactiveError') idle()
        else fail(e)
      }
      // IndexedDB looks at the transaction before it looks at the key. NaN is no key, so it
      // sends no request and only tells whether this task may still use the transaction, even
      // while a request has yet to complete. A valid key also keeps the transaction open until
      // its result shows whether the callback went on.
      const check = (key: number) => {
        checking = false
        try {
          internal.getKey(key).onsuccess = () => {
            if (q.active && !current) idle()
          }
        } catch (e) {
          if ((e as DOMException).name !== 'DataError') return requestFailed(e)
        }
        if (q.failure) fail(q.failure.error)
        else if (!current && !q.active) next()
      }
      const next = (value?: unknown, request?: IDBRequest) => {
        try {
          if (current && q.active !== undefined) {
            current.value = value
            current.request = request
            current.done = true
            current.resolve?.(result(current))
            if (asked) {
              const now = performance.now()
              if (now - asked < 8) {
                asked = 0
                clock ??= internal.get('revision')
              } else {
                // A chained revision comes at once on such a page. A predicted one takes a frame.
                if (slow) predict = false
                slow = true
                asked = now
              }
            }
          }
          // Drain queued writes iteratively, including large synchronous batches.
          while (index < q.length) {
            current = q[index++]
            if (current(tx, next, emit, fail, serial) !== queued) {
              if (rowFirst && !clock && !failure) clock = internal.get('revision')
              return
            }
            current.finished = q.finished
            current = undefined
            value = request = undefined
          }
          if (q.active) {
            current = undefined
            // Let the callback issue its next request first, also after a helper of its own or
            // Promise.all. Longer microtask chains can still resume.
            let hops = 10
            const wait = () => {
              if (current || !q.active) return
              if (hops--) queueMicrotask(wait)
              else check(0)
            }
            return wait()
          }
          // A callback's requests never wait behind a check. Its results are events of this
          // transaction, and a browser can resume a wait on something else inside one of them,
          // where it passes for a wait on the transaction. The check follows the callback.
          if (q.active === false && unsettled(probe)) {
            current = undefined
            return calibrate(probe!, internal, next, fail)
          }
          last = value as R
          resultRequest = request
          if (!changes.length) return
          const req = (clock ??= internal.get('revision'))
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
          requestFailed(e)
        }
      }
      const begin = () => {
        serial = this.options.serial ?? !!probe?.serial
        if (serial !== this.$serial)
          this.report('schedule', (this.$serial = serial) ? 'serial' : 'pipelined')
        // Only a transaction with a callback starts while a suspicion has no answer. It chains its
        // requests meanwhile, so that the first result belongs to the callback's first request.
        if (probe && probe.due < 0) serial = true
        // After a handoff or a missed prediction, read the stored revision
        // first. A warm updater can overlap the row and revision requests.
        const pipeline = !q.readonly && !serial && commands.length
        predict = pipeline && !hint.stale
        // An ordinary write in WebKit sends its row first too, because the row can hold a Blob.
        // A callback there reads the revision along with its second request, or last if results
        // take a frame each. The revision would hold the first result back for one more.
        const late = pipeline && q.active !== undefined && webkit()
        if (late) asked = performance.now()
        else {
          rowFirst = (commands[0] as UpdateCommand<unknown>)?.[updating]
            ? predict && warm && hint.value
            : pipeline && webkit()
          if (pipeline && !rowFirst) clock = internal.get('revision')
        }
        if (q.failure) return fail(q.failure.error)
        if (q.active)
          q.resume = () => {
            if (!current && q.active) next()
            else if (!checking) {
              // One activity check covers a synchronous burst or callback settlement.
              checking = true
              queueMicrotask(() => check(NaN))
            }
          }
        next()
      }
      // A pending check holds the first request back for its answer, except ahead of a callback.
      if (q.active === undefined && unsettled(probe)) calibrate(probe!, internal, begin, fail)
      else begin()
    })
  }
  transaction<N extends keyof S & string, R = void, Mode extends ModeOption = 'readwrite'>(
    names: readonly N[],
    callback: (tx: Transaction<S, N, Mode>) => R | PromiseLike<R>,
    options?: { mode: Mode },
  ): Promise<R> {
    const q: Queue = [],
      scope = Object.create(null)
    q.active = true
    q.readonly = options?.mode === 'readonly'
    try {
      for (const name of names) scope[name] = new Store(this, name, q)
      const value = callback(scope)
      const then = (value as { then?: unknown } | null)?.then
      const finish = (v: unknown) => {
        q.result = v
        q.active = false
        q.resume?.()
      }
      if (typeof then === 'function' && then !== listen)
        Promise.resolve(value).then(finish, (error) => {
          q.failure = { error }
          finish(undefined)
        })
      else finish(value)
    } catch (e) {
      failQueue(q, e)
      return Promise.reject(e)
    }
    return (q.finished = this.run<R>([...names], q))
  }
}
export function database<S extends Spec>(name: string, options: Config<S>) {
  return new Database<S>(name, options) as Database<S> & { [K in keyof S]: StoreOf<S[K]> }
}
type Filter<T, K extends keyof T, M> = K extends M
  ? NonNullable<T[K]> extends readonly (infer E)[]
    ? E
    : never
  : T[K]
type Filters<T, F extends Field<T>, M> = { [K in F]?: Filter<T, K, M> }
type Update<T, P extends keyof T> =
  ((row: T) => T | null | undefined) | (Partial<Omit<T, P>> & { [K in P]?: never })

type Bounds = {
  field: string
  values?: readonly Key[]
  low?: Key
  high?: Key
  openLow?: boolean
  openHigh?: boolean
}
type Test = [test: (row: any, ...values: any[]) => unknown, ...values: unknown[]]
type Settings = {
  invalid?: [string, unknown]
  equal?: Record<string, any>
  ranges?: Bounds[]
  tests?: Test[]
  order?: string
  desc?: boolean
  limit?: number
  scan?: boolean
}
export type Cursor = { key: Key; primaryKey: Key }
export type Page<T> = { rows: T[]; cursor?: Cursor }
const warnings = new WeakMap<Database, Set<string>>()
function invalid(name: string, value: unknown): never {
  throw new DOMException(
    name +
      ': invalid ' +
      (value == null || Number.isNaN(value) ? String(value) : typeof value) +
      (typeof value === 'boolean' ? '. IndexedDB cannot index booleans. Use 0 and 1 or a string' : ''),
    'DataError',
  )
}
// Let IndexedDB validate keys first. Inspect the input only on failure.
function keyError(error: unknown, table: string, key: unknown): never {
  if ((error as DOMException)?.name === 'DataError') invalid(table, key)
  throw error
}
function exactKey(table: string, key: Key) {
  try {
    return IDBKeyRange.only(key)
  } catch (e) {
    keyError(e, table, key)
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
function multi(def: Definition, field: string) {
  return def.indexes.some((i) => i.multi && i.fields[0] === field)
}
function plan(def: Definition, s: Settings) {
  const equal = s.equal ?? {},
    filters = Object.keys(equal),
    intervals = s.ranges ?? [],
    order = s.order
  if ((order && multi(def, order)) || intervals.some((r) => !r.values && multi(def, r.field)))
    throw Error('Cannot order or range over a multi-entry field')
  const primary = [def.key]
  const candidates = [primary]
  if (filters.length || intervals.length || order)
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
    const ordered =
      !order ||
      order === (next ?? def.key) ||
      Object.hasOwn(equal, order) ||
      (!!range?.values && order === (path[keys.length + 1] ?? def.key))
    // A compound prefix is a contiguous interval of compound keys.
    // Only fully populated records participate in compound indexes.
    if (!keys.length && !range && (order ? order !== next : filters.length || intervals.length))
      continue
    if (!ordered && !s.scan) continue
    const score =
      keys.length * 8 +
      (range?.values ? 7 : range ? 4 : 0) +
      (ordered ? 2 : 0) +
      Number(path[0] === def.key)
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
  // No index can answer a function, so it adds nothing to the suggestions.
  if (s.tests) remaining.push('filter()')
  const interval = { prefix, ...bounded }
  const merge = !!(
    (index && multi(def, fields[0])) ||
    (bounded?.values && order && order !== bounded.field)
  )
  return {
    index,
    fields,
    interval,
    merge,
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
type Selection<T> = Page<T> & { total: number }
type SelectOptions<T> = {
  cursor?: Cursor
  page?: boolean
  count?: boolean
  signal?: AbortSignal
  // Takes each row instead of collecting them. True ends the read.
  each?: (row: T) => unknown
}
function bounds(p: Plan, prefix: Key[]) {
  const { low, high, openLow, openHigh } = p.interval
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
function matches(def: Definition, s: Settings, row: Record<string, Key>) {
  const has = (field: string, key: Key) => {
    const value = row[field]
    return Array.isArray(value) && multi(def, field)
      ? value.some((v) => valid(v) && !cmp(v, key))
      : !cmp(value, key)
  }
  try {
    for (const k in s.equal) {
      if (Object.hasOwn(s.equal, k) && !has(k, s.equal[k])) return false
    }
    for (const r of s.ranges ?? [])
      if (
        r.values
          ? !r.values.some((v) => has(r.field, v))
          : (r.low === undefined && r.high === undefined && !valid(row[r.field])) ||
            (r.low !== undefined && cmp(row[r.field], r.low) < Number(!!r.openLow)) ||
            (r.high !== undefined && cmp(row[r.field], r.high) > -Number(!!r.openHigh))
      )
        return false
  } catch {
    return false
  }
  // What a test throws must reach the caller, unlike a value that cannot be compared.
  return (s.tests ?? []).every(([test, ...values]) => {
    const passed = test(row, ...values)
    synchronous(passed)
    return passed
  })
}
export class Query<
  T,
  P extends Field<T>,
  F extends Field<T>,
  M extends string = never,
  Mode extends Access = 'db',
> {
  protected commands?: Queue
  constructor(
    readonly db: Database,
    readonly name: string,
    readonly settings: Settings = {},
  ) {}
  get definition(): Definition {
    return this.db.options.tables[this.name]
  }
  protected bindQueue(q: Queue) {
    this.commands = q
    if (q.readonly || this instanceof Store)
      for (const k of writers) {
        const methods = this as unknown as Record<Write, Function | undefined>
        methods[k] = q.readonly ? undefined : methods[k]!.bind(this)
      }
  }
  protected submit<R>(cmd: Job): WriteResult<R, Mode> {
    const q = this.commands
    if (!q) return this.db.run<R>([this.name], [cmd]) as WriteResult<R, Mode>
    if (q.active) {
      q.push(cmd)
      q.resume?.()
    } else cmd.failed = { error: Error('Transaction callback has ended') }
    return { job: cmd, then: listen } as unknown as WriteResult<R, Mode>
  }
  protected read<R>(
    work: (
      store: IDBObjectStore,
      done: (value: R, detail?: string) => void,
      fail: (e: unknown) => void,
    ) => void,
  ): Promise<R> {
    if (!this.commands) return this.db.read(this.name, work)
    return Promise.resolve(
      this.submit<R>((tx, next, _, fail) =>
        work(tx.objectStore(this.name), (value) => next(value), fail),
      ),
    )
  }
  // A read of any tables, inside the transaction of this query or in a snapshot of its own.
  protected gather<R>(tables: readonly string[], command: Job): Promise<R> {
    if (this.commands) return Promise.resolve(this.submit<R>(command))
    const q: Queue = [command]
    q.readonly = true
    return this.db.run<R>([...tables], q)
  }
  private with<G extends Field<T> = F>(patch: Settings) {
    const q = new Query<T, P, G, M, Mode>(this.db, this.name, { ...this.settings, ...patch })
    if (this.commands) q.bindQueue(this.commands)
    return q as Mode extends 'readonly' ? Omit<typeof q, QueryWrite | 'db'> : typeof q
  }
  where(equal: Filters<T, F, M>) {
    return this.with({ equal: { ...this.settings.equal, ...equal } })
  }
  anyOf<K extends F>(field: K, values: readonly Filter<T, K, M>[]) {
    return this.with({
      // Exact intervals take priority over a range on the same field.
      ranges: [{ field, values: values as readonly Key[] }, ...(this.settings.ranges ?? [])],
    })
  }
  startsWith<K extends Exclude<F, M>>(
    field: K & (string extends T[K] ? K : Extract<T[K], string> extends never ? never : K),
    prefix: string,
  ) {
    if (typeof prefix !== 'string') return this.with({ invalid: [field, prefix] })
    // Increment the last non-FFFF code unit. Binary keys follow all strings.
    const base = prefix.replace(/\uffff+$/, '')
    const high = base
      ? base.slice(0, -1) + String.fromCharCode(base.charCodeAt(base.length - 1) + 1)
      : new ArrayBuffer(0)
    return this.between<K>(field, prefix as T[K], high as T[K], { openHigh: true })
  }
  between<K extends Exclude<F, M>>(
    field: K,
    low?: T[K],
    high?: T[K],
    options: { openLow?: boolean; openHigh?: boolean } = {},
  ) {
    const range = { field, low: low as Key, high: high as Key, ...options }
    return this.with({ ranges: [...(this.settings.ranges ?? []), range] })
  }
  orderBy(field: Exclude<F, M>, direction: 'asc' | 'desc' = 'asc') {
    return this.with({ order: field, desc: direction === 'desc' })
  }
  limit(limit: number) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 0xffffffff)
      throw RangeError('Invalid limit')
    return this.with({ limit })
  }
  // Without an index every field can be compared, so the types allow all of them from here on.
  scan() {
    return this.with<Field<T>>({ scan: true })
  }
  // Live queries tell two tests apart by their source and these values, not by what they capture.
  filter<V extends unknown[]>(test: (row: T, ...values: V) => unknown, ...values: V) {
    return this.with({ tests: [...(this.settings.tests ?? []), [test, ...values]] })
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
  // The conditions alone, for a row that was found by its primary key.
  private accepts(row: T) {
    return matches(this.definition, this.settings, row as Record<string, Key>)
  }
  matches(row: T) {
    if (!this.accepts(row)) return false
    // Rows with incomplete compound keys do not participate in the native index.
    const p = (this.orderPlan ??= this.explain())
    return !p.index || p.requires.every((field) => valid((row as any)[field]))
  }
  compare(a: T, b: T) {
    const p = (this.orderPlan ??= this.explain()),
      fields = p.sort ? [this.settings.order!] : p.fields
    // The matched array element or interval prefix varies between streams.
    const start = p.merge && !p.sort ? p.fields.length - p.requires.length : 0
    for (let i = start; i <= fields.length; i++) {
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
  private select(
    store: IDBObjectStore,
    deliver: (value: Selection<T>, detail?: string) => void,
    fail: (err: unknown) => void,
    { cursor, page, count, signal, each }: SelectOptions<T> = {},
  ) {
    signal?.throwIfAborted()
    const s = this.settings
    if (s.invalid) invalid(this.name + '.' + s.invalid[0], s.invalid[1])
    const check = (field: string, value: Key) => {
      if (!valid(value)) invalid(this.name + '.' + field, value)
    }
    for (const k in s.equal) check(k, s.equal[k])

    let empty = false,
      lower: Key | undefined,
      upper: Key | undefined
    for (const r of s.ranges ?? []) {
      // Validate residual bounds too, even if another interval is empty.
      if (r.values) {
        for (const v of r.values) check(r.field, v)
        if (!r.values.length) empty = true
        continue
      }
      const { low = -Infinity, high = low } = r
      check(r.field, low)
      check(r.field, high)
      const open = r.low !== undefined && r.high !== undefined && (r.openLow || r.openHigh)
      if (cmp(low, high) >= (open ? 0 : 1)) empty = true
      // Within one index key, the intersection of primary key ranges is contiguous.
      if (r.field === this.definition.key) {
        if (r.low !== undefined && (lower === undefined || cmp(lower, low) < 0)) lower = low
        if (r.high !== undefined && (upper === undefined || cmp(upper, high) > 0)) upper = high
      }
    }
    const p = this.explain()
    if (page && p.sort) throw Error('Cursor pagination requires indexed ordering')
    if (empty) return deliver({ rows: [], total: 0 })
    const source = p.index ? store.index(p.index) : store,
      max = s.limit ?? (page ? 100 : Infinity),
      { values, prefix } = p.interval
    // Rows that are sorted or merged here only have an order once all of them have been read.
    const stream = p.sort || values ? undefined : each
    const done = guard(fail, (value: Selection<T>, detail?: string) => {
      if (each && !stream) for (const row of value.rows) each(row)
      deliver(value, detail)
    })
    let examined = 0
    const detail = (n: number) =>
      this.db.diagnostics.size
        ? this.name + ' examined ' + examined + ' returned ' + Math.min(n, max)
        : undefined
    const walk = (keys: Key[], cursor: Cursor | undefined, done: typeof deliver) => {
      const range = bounds(p, keys),
        rows: T[] = [],
        records = typeof (source as any).getAllRecords === 'function'
      // A bounded first page needs one extra record to determine whether a cursor exists.
      // Resume through the cursor path to handle duplicates and deleted boundary rows.
      if (!cursor && !p.remaining.length && !p.sort && !stream) {
        if (count) {
          const r = source.count(range)
          r.onsuccess = () => done({ rows, total: r.result })
          return
        }
        // Without getAllRecords, reading every row and reversing them still beats a cursor.
        if (!page && (!s.desc || (!records && max === Infinity))) {
          const r = source.getAll(range, s.limit)
          r.onsuccess = () => {
            if (signal?.aborted) return fail(signal.reason)
            const rows = s.desc ? r.result.reverse() : r.result
            done({ rows, total: rows.length })
          }
          return
        }
        if (records && (!page || max < 0xffffffff)) {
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
      if (!p.index || keys.length !== p.fields.length) lower = upper = undefined
      // Rows that are sorted afterwards arrive forwards, also for a descending order.
      const reverse = s.desc && !p.sort,
        sign = reverse ? -1 : 1,
        start = reverse ? upper : lower,
        end = reverse ? lower : upper
      let total = 0,
        last: Cursor | undefined
      const finish = (cursor?: Cursor) => done({ rows, total, cursor }, detail(total))
      // Explicit, unindexed ordering needs the best k rows. Trim each
      // 2k window and sort unlimited scans just once at the end.
      const trim = () => {
        rows.sort((a, b) => this.compare(a, b))
        if (rows.length > max) rows.length = max
      }
      const exhausted = () => {
        if (p.sort) trim()
        finish()
      }
      // Takes the next row. Returns true once the result is complete.
      const visit = (row: any, at?: IDBCursor) => {
        examined++
        if (p.remaining.length && !matches(this.definition, s, row)) return
        if (total >= max && !p.sort) {
          finish(last)
          return true
        }
        total++
        if (stream) {
          if (stream(row)) {
            finish()
            return true
          }
        } else if (!count) {
          rows.push(row)
          if (p.sort && rows.length === 2 * max) trim()
        }
        if (p.sort || total < max) return
        if (!page) {
          finish()
          return true
        }
        last = { key: at!.key, primaryKey: at!.primaryKey }
      }
      const step = (cursor: Cursor | undefined, resume: boolean) => {
        const request = source.openCursor(range, reverse ? 'prev' : 'next')
        request.onsuccess = () => {
          try {
            signal?.throwIfAborted()
            const c = request.result
            if (!c || (end !== undefined && sign * cmp(c.primaryKey, end) > 0)) return exhausted()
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
            if (!visit(c.value, c)) c.continue()
          } catch (e) {
            fail(e)
          }
        }
      }
      const { key } = this.definition
      // Only a page cursor excludes its own row. matches() checks open bounds.
      if (cursor || start !== undefined || end !== undefined || page)
        return step(
          cursor ?? (start === undefined ? cursor : { key: range!.lower, primaryKey: start }),
          !!cursor,
        )
      if ((reverse && !records) || [key, ...p.fields].some((field) => field.includes('.')))
        return step(undefined, false)
      // An event for every row adds up, above all where a page gets one per frame. Read batches
      // instead. They grow only while they arrive quickly, so large values never pile up.
      const fixed = p.index && keys.length === p.fields.length
      const place = (row: any): Key =>
        !p.index ? row[key] : p.fields.length > 1 ? p.fields.map((k) => row[k]) : row[p.fields[0]]
      const batch = (from: IDBKeyRange | undefined, size: number, skip: number) => {
        const count = skip + size,
          begun = performance.now()
        const r: IDBRequest<any[]> = reverse
          ? (source as any).getAllRecords({ query: from, direction: 'prev', count })
          : source.getAll(from, count)
        r.onsuccess = () => {
          try {
            signal?.throwIfAborted()
            const found = reverse ? r.result.map((record) => record.value) : r.result
            const more = found.length === count,
              tail = found[count - 1]
            // The next batch starts at the last key again and skips the rows that share it.
            // Find them before a callback can change a row.
            let same = fixed ? count : 1,
              next: Cursor | undefined
            if (more) {
              next = { key: fixed ? from!.lower : place(tail), primaryKey: tail[key] }
              while (same < count && !cmp(place(found[count - 1 - same]), next.key)) same++
            }
            for (let i = skip; i < found.length; i++) if (visit(found[i])) return
            if (!next) return exhausted()
            const took = performance.now() - begun,
              quick = took < 40
            // Where a limit may be close, a large batch would read rows that nobody asked for.
            if (quick)
              size = Math.min(
                size * (max < Infinity ? 4 : Math.max(4, Math.floor(64 / (took || 1)))),
                1024,
              )
            if (same === count) {
              // A batch cannot start between rows with one index key. Read them again with as many
              // new ones, or continue with a cursor if they are large.
              if (!quick) return step(next, true)
              size = Math.max(size, count)
            }
            const { lower, upper, lowerOpen, upperOpen } = range ?? ({} as Partial<IDBKeyRange>)
            batch(
              reverse
                ? lower === undefined
                  ? IDBKeyRange.upperBound(next.key)
                  : IDBKeyRange.bound(lower, next.key, lowerOpen)
                : upper === undefined
                  ? IDBKeyRange.lowerBound(next.key)
                  : IDBKeyRange.bound(next.key, upper, false, upperOpen),
              size,
              same,
            )
          } catch (e) {
            fail(e)
          }
        }
      }
      batch(range, Math.min(Math.max(max, 4), 16), 0)
    }
    if (!values) return walk(prefix, cursor, done)
    // Every interval contributes at most its first k matches. Resume each
    // ordered stream at the same suffix and primary key, even after deletion.
    const parts = [...values].sort(cmp).filter((v, i, a) => !i || cmp(v, a[i - 1]))
    const rows: T[] = []
    let pending = parts.length,
      more = false,
      total = 0
    // Scalar intervals are disjoint. Only multi-entry counts need row identities.
    if ((source as IDBIndex).multiEntry) count = false
    for (const value of parts) {
      const keys = [...prefix, value]
      let resume = cursor
      if (cursor && p.merge)
        resume = {
          key: p.fields.length === 1 ? value : [...keys, ...(cursor.key as Key[]).slice(keys.length)],
          primaryKey: cursor.primaryKey,
        }
      walk(keys, resume, (part, cost) => {
        total += part.total
        if (!cost) examined += part.total + Number(!!part.cursor)
        for (const row of part.rows) rows.push(row)
        if (part.cursor) more = true
        if (--pending) return
        if (count) return done({ rows, total }, detail(total))
        rows.sort((a, b) => this.compare(a, b))
        const unique = rows.filter((v, i) => !i || this.compare(v, rows[i - 1]))
        more ||= unique.length > max
        unique.length = Math.min(max, unique.length)
        const last = unique.at(-1) as Record<string, Key>
        const key = (k: string) => last[k]
        done(
          {
            rows: unique,
            total: unique.length,
            cursor:
              page && more
                ? {
                    key: p.fields.length === 1 ? key(p.fields[0]) : p.fields.map(key),
                    primaryKey: key(this.definition.key),
                  }
                : undefined,
          },
          detail(unique.length),
        )
      })
    }
  }
  private execute(options?: SelectOptions<T>) {
    return this.read<Selection<T>>((store, done, fail) => this.select(store, done, fail, options))
  }
  updateAll(change: Update<T, P>) {
    return this.submit<number>((tx, next, emit, fail) => {
      const store = tx.objectStore(this.name)
      // Select before editing. A changed index key must never revisit a row.
      this.select(
        store,
        ({ rows }) => {
          const edits: Change[] = []
          let last: unknown,
            pending = 0
          const broken = (e: unknown) => fail(unstorable(e, this.name, [last]))
          try {
            for (const row of rows) {
              const old = structuredClone(row),
                key = old[this.definition.key as P] as Key
              last = applyChange(this, row, change, key)
              if (last !== undefined)
                edits.push({
                  table: this.name,
                  key,
                  old,
                  value: last ?? undefined,
                  known: true,
                  deleted: last === null,
                })
            }
            pending = edits.length
            if (!pending) return next(0)
            const values = edits.map(({ value }) => value)
            const send = (i: number) => {
              last = values[i]
              const write = edits[i].deleted ? store.delete(edits[i].key!) : store.put(last)
              write.onsuccess = guard(fail, () => {
                emit(edits[i])
                if (!--pending) next(edits.length)
              })
            }
            inOrder(store, values, send, broken)
          } catch (e) {
            broken(e)
          }
        },
        fail,
      )
    })
  }
  deleteAll() {
    return this.updateAll(() => null)
  }
  async page(cursor?: Cursor): Promise<Page<T>> {
    const { rows, cursor: next } = await this.execute({ cursor, page: true })
    return { rows, cursor: next }
  }
  async toArray(signal?: AbortSignal) {
    return (await this.execute({ signal })).rows
  }
  // Goes through the rows in order without keeping them.
  async each(visit: (row: T) => void, signal?: AbortSignal) {
    await this.execute({ signal, each: (row) => synchronous(visit(row)) })
  }
  async first() {
    return (await this.limit(1).toArray())[0] as T | undefined
  }
  async count() {
    return Math.min(this.settings.limit ?? Infinity, (await this.execute({ count: true })).total)
  }
}
function applyChange<T, P extends keyof T>(
  target: WriteTarget,
  row: T,
  change: Update<T, P>,
  key: Key,
) {
  let value: any
  if (typeof change === 'function') value = change(row)
  else {
    value = { ...row, ...change }
    // Skip a patch that repeats what is stored. Compare by identity, so a new object always counts.
    const stored = (k: string) => Object.hasOwn(row as object, k) && Object.is(row[k as P], value[k])
    if (Object.keys(value).every(stored)) return
  }
  synchronous(value)
  if (value != null) {
    if (target.db.hooks.size) value = snapshot(target, [value])[0]
    const id = (value as Record<string, Key>)[target.definition.key]
    if (id !== key && (!valid(id) || cmp(id, key)))
      throw Error(
        typeof change === 'function' && id === undefined
          ? 'The callback returned a row without ' +
              target.definition.key +
              '. Return the whole row, such as { ...row, changed: true }'
          : 'Cannot change primary key',
      )
  }
  return value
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
export class Store<
  T,
  P extends Field<T>,
  F extends Field<T>,
  A extends boolean,
  M extends string = never,
  Mode extends Access = 'db',
> extends Query<T, P, F, M, Mode> {
  constructor(db: Database, name: string, commands?: Command[]) {
    super(db, name)
    if (commands) this.bindQueue(commands)
  }
  get(key: T[P]) {
    return this.read<T | undefined>((s, done) => {
      try {
        const r = s.get(key as Key)
        r.onsuccess = () => done(r.result)
      } catch (e) {
        keyError(e, this.name, key)
      }
    })
  }
  getMany(keys: readonly T[P][]): Promise<(T | undefined)[]> {
    if (!keys.length && !this.commands) return Promise.resolve([])
    const list = keys.slice() as Key[]
    return this.read((store, done, fail) => {
      const direct = () => {
        // Frame-limited pages need to issue one request per success. Convert
        // mutable keys once before yielding, with the native validation rules.
        const result: any[] = list
        const probe = schedule(this.db, store.transaction, list.length - 1)
        // Inside a transaction callback the check waits until that callback has settled.
        if (!this.commands && unsettled(probe)) return calibrate(probe!, store, direct, fail)
        if (this.db.options.serial ?? probe?.serial) {
          const keys = list.map((key) => exactKey(this.name, key))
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
        // Requests finish in issue order. Reuse the private copy, also for duplicate keys and
        // holes. Rows are converted when they are read, so take some while others are on their way.
        let last: IDBRequest | undefined
        let i = 0,
          taken = 0
        const take = (end: number) => () => {
          for (; taken < end; taken++) result[taken] = result[taken]?.result
          if (end === result.length) done(result)
        }
        try {
          for (; i < result.length; i++)
            if (i in result) {
              result[i] = last = store.get(result[i])
              if (i % 8 === 7) last.onsuccess = take(i + 1)
            }
        } catch (e) {
          keyError(e, this.name, result[i])
        }
        const finish = take(result.length)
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
    return this.read<boolean>((s, done) => {
      try {
        const r = s.getKey(key as Key)
        r.onsuccess = () => done(r.result !== undefined)
      } catch (e) {
        keyError(e, this.name, key)
      }
    })
  }
  private write<R = T[P]>(
    method: 'add' | 'put' | 'delete' | 'clear',
    values: readonly any[],
    batch = false,
  ) {
    const cmd: Job = (tx, next, emit, fail, serial) => {
      const count = values.length
      const waitForResult = this.commands?.active || cmd.resolve
      if (!count) return waitForResult ? next() : queued
      const table = this.name,
        store = tx.objectStore(table)
      // Local observers need keys for incremental patches. Hooks need every change.
      // Across contexts only table names are published, irrespective of batch size.
      const hooks = this.db.hooks.size
      const detailed = hooks || (count <= 64 && peers.has(this.db.name))
      const replaced =
        count <= 64 && method !== 'add' && method !== 'clear' && detailed && compared(this.db.name)
      const probe = this.commands ? undefined : schedule(this.db, tx, count)
      if (!detailed) emit({ table })
      const group = batch && !hooks && detailed ? { table } : undefined
      const deleted = method === 'delete' || method === 'clear'
      const split = !serial && probe?.remaining && count > 8 ? 6 : 0
      // The only request of a transaction needs no look at its value.
      const files =
        !deleted && (count > 1 || replaced || this.commands) && webkit() ? values.map(holdsBlob) : []
      const wait = serial || split || hooks || waitForResult || files.includes(true)
      if (detailed || split || files.includes(true) || (serial && count > 1)) {
        values =
          method === 'delete' ? values.map((key) => exactKey(table, key).lower) : snapshot(this, values)
      }
      // Pipeline ordinary commands. Interactive writes also need the request
      // result before the callback can resume.
      let last: IDBRequest | undefined
      const send = (start: number) => {
        let end = serial ? start + 1 : !start && split ? split : count
        // A row with a Blob waits for the rows before it, unless they end with another Blob.
        for (let i = start + 1; i < end; ++i) if (files[i] && !files[i - 1]) end = i
        for (let i = start; i < end; ++i) {
          const value = values[i]
          let req: IDBRequest, previous: IDBRequest | undefined
          try {
            if (replaced && !files[i]) {
              const id = method === 'delete' ? value : value?.[this.definition.key]
              if (valid(id)) previous = store.get(id)
            }
            req = store[method](value)
          } catch (e) {
            const { key } = this.definition,
              id = value?.[key]
            if (method === 'delete') keyError(e, table, value)
            if ((e as DOMException)?.name === 'DataError' && !valid(id)) invalid(table + '.' + key, id)
            throw unstorable(e, table, values)
          }
          last = req
          const entry: Change | undefined = detailed
            ? {
                table,
                key: method === 'delete' ? value : undefined,
                deleted,
                // A key that the browser generates is always new.
                known:
                  method === 'add' ||
                  (this.definition.auto && !deleted && value?.[this.definition.key] === undefined),
                value: deleted ? undefined : value,
              }
            : undefined
          if (previous)
            previous.onsuccess = () => {
              entry!.old = previous.result
              entry!.known = true
            }
          // Reserve the slot now and fill generated keys before publication.
          if (entry && !hooks) emit(entry, group)
          const resume = wait && i + 1 === end
          if (!resume && (!entry || (!hooks && deleted))) continue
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
              if (end === count) return next(batch ? undefined : req.result)
              if (split !== end) return proceed(end)
              const rest = () => {
                serial = probe!.serial
                proceed(end)
              }
              // The first requests looked slow. Find out why before sending the rest.
              if (unsettled(probe)) calibrate(probe!, store, rest, fail)
              else rest()
            } catch (error) {
              fail(error)
            }
          }
        }
      }
      const proceed = (start: number) => {
        // Only the first row of an ordinary write has nothing ahead of it.
        if (files[start] && (start || this.commands)) quiet(store, fail, () => send(start))
        else send(start)
      }
      proceed(0)
      if (!wait) {
        if (!this.commands && !batch) return next(undefined, last)
        if (!batch) cmd.request = last
        return queued
      }
    }
    return this.submit<R>(cmd)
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
  update(key: T[P], change: Update<T, P>) {
    const command: UpdateCommand<T> = (tx, next, emit, fail, serial) => {
      const store = tx.objectStore(this.name)
      const apply = (row: T | undefined, cursor?: IDBCursorWithValue | null) => {
        let value: T | undefined
        const broken = (e: unknown) => fail(unstorable(e, this.name, [value]))
        try {
          if (row === undefined) return next()
          const observed =
            this.db.hooks.size || peers.has(this.db.name) || this.commands?.active || command.resolve
          // Even an unconsumed write can be awaited later, after its updater mutated the input.
          const old = observed || this.commands ? structuredClone(row) : undefined
          const changed = applyChange(this, row, change, key as Key)
          // A callback may have mutated its input. Recover the stored value in this transaction.
          if (changed === undefined)
            return !old && typeof change === 'function'
              ? next(undefined, store.get(key as Key))
              : next(old ?? row)
          value = changed ?? undefined
          // Check descriptors before IndexedDB can invoke a getter that
          // changes the object. Only scalar data properties can be copied.
          const copy =
            !observed && command.following && value !== undefined ? flatSnapshot(value) : undefined
          const send = () => {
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
                next(this.commands?.active ? structuredClone(value) : value)
              } catch (error) {
                fail(error)
              }
            }
          }
          if (webkit() && holdsBlob(value)) {
            value = structuredClone(value)
            quiet(store, broken, send)
          } else send()
        } catch (e) {
          broken(e)
        }
      }
      if (command.row) {
        apply(command.row)
        command.row = undefined
        return
      }
      try {
        const req = serial && key != null ? store.openCursor(key as Key) : store.get(key as Key)
        if (!this.commands) schedule(this.db, tx, 1)
        req.onsuccess = () => (serial ? apply(req.result?.value, req.result) : apply(req.result))
      } catch (e) {
        keyError(e, this.name, key)
      }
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
export { applyChanges } from './changes.js'
export { summarize, type Measure, type Summary } from './summary.js'
export { include, list, many, one, type Included, type Relation } from './relations.js'
