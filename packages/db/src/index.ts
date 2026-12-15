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
    if (
      fields.some((k) => !k || k.includes('+')) ||
      this.indexes.some((i) => i.fields.join('+') === fields.join('+'))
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
  next: (value?: any) => void,
  emit: (change: Change) => void,
  fail: (e: unknown) => void,
) => void
type Listener = (commit: Commit) => void
type Scope = Record<string, Commands<any>>
const meta = '$quark'
const sender =
  typeof crypto === 'undefined' ? Math.random() : crypto.getRandomValues(new Uint32Array(4)).join('-')
const peers = new Map<string, Set<Listener>>()
function synchronous(value: any) {
  if (value?.then) {
    Promise.resolve(value).catch(() => {})
    throw TypeError('Use a synchronous transaction callback')
  }
}
function schema(db: IDBDatabase, tx: IDBTransaction, options: Config<any>, upgrade: boolean) {
  const { tables, drop = [] } = options
  const remove = (name: string, fn: () => void) => {
    if (!upgrade || !drop.includes(name)) throw Error('Declare drop for ' + name + ' and bump version')
    fn()
  }
  if (upgrade && !db.objectStoreNames.contains(meta)) db.createObjectStore(meta)
  if (!db.objectStoreNames.contains(meta)) throw Error('Missing metadata. Bump version')
  for (const name of Array.from(db.objectStoreNames)) {
    if (name !== meta && !Object.hasOwn(tables, name)) remove(name, () => db.deleteObjectStore(name))
  }
  for (const [name, def] of Object.entries<Definition>(tables)) {
    let store = db.objectStoreNames.contains(name) ? tx.objectStore(name) : undefined
    if (store && (store.keyPath !== def.key || store.autoIncrement !== def.auto)) {
      remove(name, () => db.deleteObjectStore(name))
      store = undefined
    }
    if (!store) {
      if (!upgrade) throw Error('Missing table. Bump version')
      store = db.createObjectStore(name, { keyPath: def.key, autoIncrement: def.auto })
    }
    const indexes = new Map(def.indexes.map((i) => [i.fields.join('+'), i]))
    for (const key of Array.from(store.indexNames)) {
      const index = store.index(key),
        item = indexes.get(key)
      if (
        !item ||
        item.unique !== index.unique ||
        index.multiEntry ||
        JSON.stringify([index.keyPath].flat()) !== JSON.stringify(item.fields)
      )
        remove(name + '.' + key, () => store!.deleteIndex(key))
      else indexes.delete(key)
    }
    for (const [key, index] of indexes) {
      if (!upgrade) throw Error('Missing index. Bump version')
      store.createIndex(key, index.fields.length === 1 ? index.fields[0] : index.fields, {
        unique: index.unique,
      })
    }
  }
}
export class Database<S extends Spec = any> {
  private connection?: Promise<IDBDatabase>
  private pending = new Map<string, IDBTransaction>()
  private channel?: BroadcastChannel
  private listeners = new Set<Listener>()
  readonly hooks = new Set<(tx: IDBTransaction, change: Change, fail: (e: unknown) => void) => void>()
  readonly diagnostics = new Set<(event: { type: string; detail: string; ms?: number }) => void>()
  constructor(
    readonly name: string,
    readonly options: Config<S>,
  ) {
    if (!Number.isSafeInteger(options.version) || options.version < 1 || !name)
      throw Error('Invalid database name or version')
    for (const key of Object.keys(options.tables)) {
      if (!key || key.startsWith('$') || key in this || key === 'then')
        throw Error('Reserved table name ' + key)
      Object.assign(this, { [key]: new Store(this, key) })
    }
  }
  open() {
    if (!this.connection) {
      const pending = new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(this.name, this.options.version)
        request.onblocked = (e) => this.options.blocked?.(e)
        request.onupgradeneeded = (e) => {
          const tx = request.transaction!
          try {
            schema(request.result, tx, this.options, true)
            for (const [version, migrate] of Object.entries(this.options.migrations ?? {}))
              if (+version > e.oldVersion && +version <= this.options.version) synchronous(migrate(tx))
          } catch (err) {
            tx.abort()
            reject(err)
          }
        }
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const db = request.result
          const reset = () => {
            if (this.connection === pending) {
              this.connection = undefined
              this.pending.clear()
            }
          }
          db.onversionchange = (e) => {
            db.close()
            reset()
            this.options.versionchange?.(e)
          }
          db.onclose = reset
          try {
            schema(db, db.transaction(Array.from(db.objectStoreNames)), this.options, false)
            resolve(db)
          } catch (e) {
            db.close()
            reject(e)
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
  close() {
    this.pending.clear()
    this.connection?.then(
      (db) => db.close(),
      () => {},
    )
    this.connection = undefined
  }
  private receive: Listener = (event) => {
    for (const fn of this.listeners) fn(event)
  }
  observe(fn: Listener) {
    const name = 'quark:' + this.name
    if (!this.listeners.size) {
      if (!peers.has(name)) peers.set(name, new Set())
      peers.get(name)!.add(this.receive)
      if (typeof BroadcastChannel !== 'undefined') {
        this.channel = new BroadcastChannel(name)
        this.channel.onmessage = (e) => {
          if (e.data.sender !== sender) this.receive(e.data)
        }
      }
    }
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
      if (!this.listeners.size) {
        this.channel?.close()
        this.channel = undefined
        const group = peers.get(name)
        group?.delete(this.receive)
        if (!group?.size) peers.delete(name)
      }
    }
  }
  private broadcast(event: Commit) {
    const name = 'quark:' + this.name
    // One delivery per local listener. Cross-context messages contain no records.
    for (const fn of peers.get(name) ?? []) fn(event)
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = this.channel ?? new BroadcastChannel(name)
      channel.postMessage({
        sender,
        revision: event.revision,
        external: true,
        changes: Array.from(new Set(event.changes.map((c) => c.table)), (table) => ({ table })),
      })
      if (!this.channel) channel.close()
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
    work: (store: IDBObjectStore, done: (value: R) => void, fail: (err: unknown) => void) => void,
  ): Promise<R> {
    const db = await this.open()
    let tx = this.pending.get(name)
    if (!tx) {
      tx = db.transaction(name)
      this.pending.set(name, tx)
      queueMicrotask(() => this.pending.delete(name))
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
        (v) => {
          if (start) this.report('read', name, performance.now() - start)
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
    this.pending.clear()
    const start = this.diagnostics.size ? performance.now() : 0
    return new Promise<R>((resolve, reject) => {
      const tx = db.transaction([...names, meta], 'readwrite')
      const internal = tx.objectStore(meta),
        changes: Change[] = []
      let index = 0,
        revision = 0,
        result: R,
        error: unknown
      const fail = (e: unknown) => {
        error = e
        try {
          tx.abort()
        } catch {}
      }
      const emit = (change: Change) => {
        changes.push(change)
        if (!remote) for (const hook of this.hooks) hook(tx, change, fail)
      }
      tx.onabort = () => {
        this.report('abort', names.join(','))
        reject(error ?? tx.error ?? new DOMException('Aborted', 'AbortError'))
      }
      tx.oncomplete = () => {
        resolve(result)
        if (start) this.report('commit', names.join(','), performance.now() - start)
        if (changes.length) this.broadcast({ revision, changes })
      }
      const next = (value?: any) => {
        try {
          if (index < commands.length) commands[index++](tx, next, emit, fail)
          else {
            result = value
            if (changes.length) {
              const req = internal.get('revision')
              req.onsuccess = () => {
                revision = (req.result ?? 0) + 1
                internal.put(revision, 'revision')
              }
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
  range?: Bounds
  order?: string
  desc?: boolean
  limit?: number
  scan?: boolean
}
export type Cursor = { key: Key; primaryKey: Key }
export type Page<T> = { rows: T[]; cursor?: Cursor }
const cmp = (a: Key, b: Key) => indexedDB.cmp(a, b)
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
    range = s.range,
    order = s.order
  const suggestions = [
    ...new Set([...filters, ...(range ? [range.field] : []), ...(order ? [order] : [])]),
  ]
  const candidates = [[def.key], ...def.indexes.map((i) => i.fields)]
  let best = -1,
    fields = [def.key],
    prefix: Key[] = [],
    bounded = false,
    sort = !!order
  for (const path of candidates) {
    const keys: Key[] = []
    for (const key of path) {
      if (!Object.hasOwn(equal, key)) break
      keys.push(equal[key])
    }
    const next = path[keys.length],
      hasRange = !!range && next === range.field
    const ordered = !order || order === next || Object.hasOwn(equal, order)
    // A compound prefix is a contiguous interval of compound keys.
    // Only fully populated records participate in compound indexes.
    if (!keys.length && !hasRange && !order && path[0] !== def.key) continue
    if (!keys.length && !hasRange && !order && (filters.length || range)) continue
    if (!keys.length && !hasRange && order && order !== next) continue
    if (!ordered && !s.scan) continue
    const score =
      keys.length * 8 + Number(hasRange) * 4 + Number(ordered) * 2 + Number(path[0] === def.key)
    if (score > best) {
      best = score
      fields = path
      prefix = keys
      bounded = hasRange
      sort = !ordered
    }
  }
  const scan = best < 0 || sort
  if (scan && !s.scan) throw Error('Call scan() or add index ' + suggestions.join('+'))
  const index = fields.length === 1 && fields[0] === def.key ? null : fields.join('+')
  const remaining = filters.filter((k) => !fields.slice(0, prefix.length).includes(k))
  if (range && !bounded) remaining.push(range.field)
  const interval = { prefix, ...(bounded ? range : {}) }
  return {
    index,
    fields,
    interval,
    direction: s.desc ? ('prev' as const) : ('next' as const),
    strategy: scan ? 'scan' : index ? 'index' : 'primary',
    remaining,
    suggestions: remaining.length || scan ? [suggestions] : [],
    sort,
  }
}
type Plan = ReturnType<typeof plan>
function bounds(p: Plan) {
  const { prefix, low, high, openLow, openHigh } = p.interval
  if (p.fields.length === prefix.length)
    return IDBKeyRange.only(prefix.length === 1 ? prefix[0] : prefix)
  if (p.fields.length > prefix.length + 1) {
    const start = low === undefined ? prefix : [...prefix, openLow ? after(low) : low]
    const end =
      high === undefined
        ? prefix.length
          ? [...prefix.slice(0, -1), after(prefix.at(-1)!)]
          : undefined
        : [...prefix, openHigh ? high : after(high)]
    return end ? IDBKeyRange.bound(start, end, false, true) : IDBKeyRange.lowerBound(start)
  }
  if (!prefix.length)
    return low === undefined
      ? high === undefined
        ? undefined
        : IDBKeyRange.upperBound(high, openHigh)
      : high === undefined
        ? IDBKeyRange.lowerBound(low, openLow)
        : IDBKeyRange.bound(low, high, openLow, openHigh)
  return IDBKeyRange.bound(
    low === undefined ? prefix : [...prefix, low],
    high === undefined ? [...prefix.slice(0, -1), after(prefix.at(-1)!)] : [...prefix, high],
    openLow,
    high === undefined || openHigh,
  )
}
function matches(s: Settings, row: any) {
  try {
    for (const [k, v] of Object.entries(s.equal ?? {})) if (cmp(row[k], v)) return false
    const r = s.range
    if (
      r &&
      ((r.low !== undefined && cmp(row[r.field], r.low) < Number(!!r.openLow)) ||
        (r.high !== undefined && cmp(row[r.field], r.high) > -Number(!!r.openHigh)))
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
    return this.with({ range: { field, low: low as Key, high: high as Key, ...options } })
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
    return plan(this.definition, this.settings)
  }
  matches(row: T) {
    return matches(this.settings, row)
  }
  compare(a: T, b: T) {
    const p = this.explain(),
      fields = p.sort ? [this.settings.order!] : p.fields
    for (const field of [...fields, this.definition.key]) {
      const diff = cmp((a as any)[field], (b as any)[field])
      if (diff) return this.settings.desc ? -diff : diff
    }
    return 0
  }
  private execute(cursor?: Cursor, page = false, count = false, signal?: AbortSignal) {
    return this.db.read<Page<T> & { total: number }>(this.name, (store, done, fail) => {
      signal?.throwIfAborted()
      const p = this.explain(),
        s = this.settings,
        source = p.index ? store.index(p.index) : store
      const range = bounds(p),
        max = s.limit ?? (page ? 100 : Infinity)
      const rows: T[] = []
      if (!p.remaining.length && !p.sort && !page) {
        if (count) {
          const r = source.count(range)
          r.onsuccess = () => done({ rows, total: Math.min(r.result, max) })
          return
        }
        if (!s.desc || 'getAllRecords' in source) {
          const r = !s.desc
            ? source.getAll(range, s.limit)
            : (source as any).getAllRecords({ query: range, direction: 'prev', count: s.limit })
          r.onsuccess = () => {
            const values = s.desc ? r.result.map((rec: any) => rec.value) : r.result
            if (signal?.aborted) fail(signal.reason)
            else done({ rows: values, total: values.length })
          }
          return
        }
      }
      if (page && p.sort) throw Error('Cursor pagination requires indexed ordering')
      let total = 0,
        last: Cursor | undefined,
        seek = !!cursor
      const request = source.openCursor(range, p.direction)
      request.onsuccess = () => {
        try {
          signal?.throwIfAborted()
          const c = request.result
          if (!c) {
            done({ rows, total })
            return
          }
          if (cursor && seek) {
            const sign = s.desc ? -1 : 1,
              delta = sign * cmp(c.key, cursor.key)
            if (delta < 0) {
              c.continue(cursor.key)
              return
            }
            const tie = cmp(c.primaryKey, cursor.primaryKey) * sign
            if (!delta && tie <= 0) {
              if (tie < 0 && p.index && c.continuePrimaryKey)
                c.continuePrimaryKey(cursor.key, cursor.primaryKey)
              else c.continue()
              return
            }
            seek = false
          }
          const row = c.value
          if (!p.remaining.length || matches(s, row)) {
            if (total >= max && !p.sort) {
              done({ rows, total, cursor: last })
              return
            }
            total++
            if (!count) {
              rows.push(row)
              if (p.sort) {
                rows.sort((a, b) => this.compare(a, b))
                if (rows.length > max) rows.pop()
              }
            }
            if (!p.sort && total === max) {
              if (!page) {
                done({ rows, total })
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
  getMany(keys: readonly T[P][]) {
    return Promise.all(keys.map((k) => this.get(k)))
  }
  has(key: T[P]) {
    return this.db.read<boolean>(this.name, (s, done) => {
      const r = s.getKey(key as Key)
      r.onsuccess = () => done(r.result !== undefined)
    })
  }
  private write(method: 'add' | 'put' | 'delete' | 'clear', value?: any) {
    return this.submit<T[P]>((tx, next, emit, fail) => {
      const store = tx.objectStore(this.name)
      const req = method === 'clear' ? store.clear() : store[method](value)
      req.onsuccess = () => {
        try {
          const deleted = method === 'delete' || method === 'clear',
            key = method === 'delete' ? value : req.result
          emit({
            table: this.name,
            key,
            deleted,
            value: deleted
              ? undefined
              : this.definition.auto
                ? { ...value, [this.definition.key]: key }
                : value,
            known: method === 'add',
          })
          next(req.result)
        } catch (e) {
          fail(e)
        }
      }
    })
  }
  put(value: Input<T, P, A>) {
    return this.write('put', value)
  }
  add(value: Input<T, P, A>) {
    return this.write('add', value)
  }
  delete(key: T[P]) {
    return this.write('delete', key) as Promise<void>
  }
  clear() {
    return this.write('clear') as Promise<void>
  }
  update(key: T[P], change: (row: T) => T | undefined) {
    return this.submit<T | undefined>((tx, next, emit, fail) => {
      const store = tx.objectStore(this.name),
        req = store.get(key as Key)
      req.onsuccess = () => {
        try {
          if (req.result === undefined) {
            next()
            return
          }
          const old = structuredClone(req.result),
            value = change(req.result)
          synchronous(value)
          if (value !== undefined && cmp((value as any)[this.definition.key], key as Key))
            throw Error('Cannot change primary key')
          const r = value === undefined ? store.delete(key as Key) : store.put(value)
          r.onsuccess = () => {
            try {
              emit({
                table: this.name,
                key: key as Key,
                old,
                value,
                known: true,
                deleted: value === undefined,
              })
              next(value)
            } catch (e) {
              fail(e)
            }
          }
        } catch (e) {
          fail(e)
        }
      }
    })
  }
  bulkPut(values: readonly Input<T, P, A>[]) {
    return this.bulk('put', values)
  }
  bulkDelete(keys: readonly T[P][]) {
    return this.bulk('delete', keys)
  }
  private bulk(method: 'put' | 'delete', values: readonly any[]) {
    return this.submit<void>((tx, next, emit, fail) => {
      const store = tx.objectStore(this.name)
      if (!values.length) {
        next()
        return
      }
      const detailed = this.db.hooks.size > 0
      values.forEach((v, i) => {
        const req = store[method](v)
        if (detailed || i === values.length - 1)
          req.onsuccess = () => {
            try {
              if (detailed) {
                const deleted = method === 'delete'
                emit({
                  table: this.name,
                  key: deleted ? v : req.result,
                  deleted,
                  value: deleted ? undefined : { ...v, [this.definition.key]: req.result },
                })
              } else emit({ table: this.name })
              if (i === values.length - 1) next()
            } catch (e) {
              fail(e)
            }
          }
      })
    })
  }
}
