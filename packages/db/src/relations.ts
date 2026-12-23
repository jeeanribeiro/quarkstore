import type { Change, Cursor, Database, Follower, Page } from './index.js'
import { applyChanges } from './changes.js'
import {
  guard,
  identify,
  meta,
  revisionOf,
  same,
  storeOf,
  valid,
  type Fail,
  type Internal,
  type Rows,
} from './internal.js'
import type { Summary, Tally } from './summary.js'

type Name<T> = keyof T & string
type RowOf<Q> = Q extends Rows<infer T> ? T : never
// The fields that a query can filter: the indexed ones, or all of them after scan().
type Filters<Q> = Q extends { where(equal: infer E): unknown } ? Name<E> : never
type Kind = 'one' | 'list' | 'many'
// `F` is the field of the including row, `V` what it has to hold and `R` what the relation adds.
export type Relation<F extends string, V, R> = {
  readonly kind: Kind
  readonly source: object
  readonly field: string
  readonly types?: { field: F; accepts: (value: V) => void; result: R }
}
type Fits<T> =
  { [F in Name<T>]: Relation<F, NonNullable<T[F]>, unknown> }[Name<T>] | Relation<never, never, unknown>
type Free<T, S> = { [K in keyof S]: K extends keyof T ? 'The row already has this field' : S[K] }
type Related<S> = { [K in keyof S]: S[K] extends Relation<any, never, infer R> ? R : never }

// The row whose primary key is stored in `field`.
export function one<T, V, F extends string>(
  rows: Rows<T> & { get(key: V): unknown },
  field: F,
): Relation<F, V, T | undefined>
export function one<T, F extends string>(rows: Rows<T>, field: F): Relation<F, any, T | undefined>
export function one(source: object, field: string): Relation<any, any, any> {
  return { kind: 'one', source, field }
}
// The rows whose primary keys are stored in the array `field`, in the order of that array.
export function list<T, V, F extends string>(
  rows: Rows<T> & { get(key: V): unknown },
  field: F,
): Relation<F, readonly V[], T[]>
export function list<T, F extends string>(rows: Rows<T>, field: F): Relation<F, readonly any[], T[]>
export function list(source: object, field: string): Relation<any, any, any> {
  return { kind: 'list', source, field }
}
// The rows that store the primary key of the including row in their `field`, or a summary of them.
export function many<R, E>(summary: Summary<R, E>, field: Name<E>): Relation<never, never, R>
export function many<Q extends Rows<any>, F extends Filters<Q>>(
  rows: Q,
  field: F,
): Relation<never, never, RowOf<Q>[]>
export function many(source: object, field: string): any {
  return { kind: 'many', source, field }
}

type Options = { signal?: AbortSignal; serial?: boolean; follow?: boolean }
// A relation of one row that has to be read.
type Job = { row: any; link: Link }
// The changes of one commit on their way through a result.
type Pass = {
  changes: readonly Change[]
  raw: Set<unknown>
  jobs: Job[]
  // The new version of each row. Several rows can share a related one.
  seen: Map<object, Map<object, object>>
}
// The parts of a summary that a relation needs. They stay out of its public types.
type Folder = {
  query: Internal
  create(): Tally
  fold(
    tx: IDBTransaction,
    query: Internal,
    done: (tally: Tally) => void,
    fail: Fail,
    signal?: AbortSignal,
  ): void
  move(tally: Tally, query: Internal, changes: readonly Change[]): object | undefined
}
// Several versions of a row in one commit count as one change, from what was there before to the
// last one. A row that moved twice would otherwise stay with the parent it had in between.
function latest(changes: readonly Change[]) {
  const last = new Map<string, Change>()
  for (const change of changes) {
    const id = identify([change.table, change.key]),
      first = last.get(id)
    last.set(id, first ? { ...change, known: first.known, old: first.old } : change)
  }
  return [...last.values()]
}
// The tally behind each summary of a live result. It moves on with the next commit.
const tallies = new WeakMap<object, Tally>()
const unread = Symbol()

// Starts every read at once, or each after the last where a page gets one result per frame.
function all(tasks: ((done: () => void) => void)[], serial: boolean | undefined, done: () => void) {
  let next = 0,
    pending = tasks.length
  if (!pending) return done()
  const settle = () => {
    if (!--pending) done()
    else if (serial) tasks[next++](settle)
  }
  do tasks[next++](settle)
  while (!serial && next < tasks.length)
}

class Link {
  readonly kind: Kind
  readonly query: Internal
  readonly nested?: Tree
  readonly folder?: Folder
  readonly tables: readonly string[]
  readonly identity: object
  private readonly field: string
  // The rows of all parents, where no index leads to those of one.
  private readonly shared?: Internal
  constructor(
    readonly name: string,
    private readonly parent: string,
    { kind, source, field }: Relation<any, any, any>,
  ) {
    this.kind = kind
    this.field = field
    const { settings, tables } = source as Summary<unknown>
    // Only a summary folds. Asking for that keeps its code out of apps that do not use one.
    if ('fold' in source) this.folder = source as unknown as Folder
    else if (source instanceof Included) this.nested = (source as unknown as { tree: Tree }).tree
    const query = (this.query = this.folder?.query ?? this.nested?.query ?? (source as Internal))
    this.tables = tables ?? [query.name]
    this.identity = { kind, field, name: query.name, settings }
    if (kind !== 'many' && (query.settings.limit || query.settings.order))
      throw Error(name + ': ' + kind + '() looks up keys. Use orderBy() and limit() with many()')
    // Report a missing index where the relation is declared.
    const { fields, interval } = this.plan(),
      { equal, order } = query.settings
    const indexed = fields.slice(0, interval.prefix.length).includes(field)
    if (kind === 'many' && !indexed && order !== field) {
      const { [field]: _, ...rest } = equal ?? {}
      this.shared = query.with({ equal: rest, limit: undefined })
    }
  }
  // How the related rows of one row are found.
  private plan() {
    const field = this.kind === 'many' ? this.field : this.query.definition.key
    return this.query.where({ [field]: 0 }).explain()
  }
  explain(): object {
    const { interval: _, ...plan } = this.plan()
    return this.nested ? { ...plan, include: this.nested.explain() } : plan
  }
  // The value of a row that its related rows depend on.
  key(row: any) {
    return row[this.kind === 'many' ? this.parent : this.field]
  }
  private keys(row: any): unknown[] {
    const key = this.key(row)
    return this.kind === 'one' ? [key] : Array.isArray(key) ? key : []
  }
  // The query for the related rows of one row.
  private of(row: any) {
    return this.query.where({ [this.field]: this.key(row) })
  }
  private pick(row: any, find: (key: unknown) => any) {
    const found = this.keys(row).flatMap((key) => {
      const related = valid(key) ? find(key) : undefined
      return related === undefined ? [] : [related]
    })
    return this.kind === 'one' ? found[0] : found
  }
  // What a row has without a look into the database, or `unread`.
  initial(row: any) {
    return this.kind === 'many' || this.keys(row).some(valid) ? unread : this.pick(row, () => undefined)
  }
  // Reads the relation of several rows at once. Those with the same key share what it finds.
  load(
    tx: IDBTransaction,
    rows: any[],
    done: (values: unknown[]) => void,
    fail: Fail,
    options: Options,
  ) {
    const { signal, serial, follow } = options,
      { folder, nested, query, shared } = this,
      store = storeOf(tx, query.name)
    // Included rows of the related table need their own relations next.
    const complete = (related: any[], values: () => unknown[]) =>
      nested ? nested.fill(tx, related, () => done(values()), fail, options) : done(values())
    if (this.kind === 'many') {
      const values: any[] = Array(rows.length)
      const total = (i: number, tally: Tally) => {
        values[i] = tally.result()
        if (follow) tallies.set(values[i], tally)
      }
      const finish = () => complete(nested ? [...new Set(values.flat())] : values, () => values)
      if (shared && rows.length > 1) {
        // Each parent would go through the same rows. Go through them once and hand them out.
        const parents = rows.map((row) => ({
          own: this.of(row),
          rows: [] as any[],
          tally: folder?.create(),
          left: query.settings.limit ?? Infinity,
        }))
        const byKey = new Map<string, typeof parents>()
        rows.forEach((row, i) => {
          const id = identify(this.key(row))
          byKey.set(id, [...(byKey.get(id) ?? []), parents[i]])
        })
        const parentsOf = (related: any) => {
          const held = related[this.field]
          if (!Array.isArray(held)) return (valid(held) && byKey.get(identify(held))) || []
          // An array is a key of its own or, in a multi-entry index, holds one in each element.
          return [...new Set([held, ...held].filter(valid).map(identify))]
            .flatMap((id) => byKey.get(id) ?? [])
            .filter(({ own }) => own.accepts(related))
        }
        let open = parents.length
        return shared
          .filter((related) => parentsOf(related).length > 0)
          .select(
            store,
            guard(fail, () => {
              parents.forEach(({ rows, tally }, i) => (tally ? total(i, tally) : (values[i] = rows)))
              finish()
            }),
            fail,
            {
              signal,
              each: (related) => {
                for (const parent of parentsOf(related)) {
                  if (!parent.left) continue
                  if (parent.tally) parent.tally.change(related, 1)
                  else parent.rows.push(related)
                  if (!--parent.left) open--
                }
                return !open
              },
            },
          )
      }
      return all(
        rows.map((row, i) => (then) => {
          const own = this.of(row)
          if (folder)
            folder.fold(
              tx,
              own,
              (tally) => {
                total(i, tally)
                then()
              },
              fail,
              signal,
            )
          else
            own.select(
              store,
              guard(fail, (found) => {
                values[i] = found.rows
                then()
              }),
              fail,
              { signal },
            )
        }),
        serial,
        finish,
      )
    }
    const wanted = new Map<string, IDBValidKey>(),
      found = new Map<string, any>()
    for (const row of rows)
      for (const key of this.keys(row)) if (valid(key)) wanted.set(identify(key), key)
    all(
      [...wanted].map(([id, key]) => (then) => {
        const request = store.get(key)
        request.onsuccess = guard(fail, () => {
          signal?.throwIfAborted()
          const related = request.result
          if (related !== undefined && query.accepts(related)) found.set(id, related)
          then()
        })
      }),
      serial,
      () =>
        complete([...found.values()], () =>
          rows.map((row) => this.pick(row, (key) => found.get(identify(key)))),
        ),
    )
  }
  private concerns(row: any, value: any, { key, known, old, value: next }: Change) {
    if (this.kind !== 'many') return this.keys(row).some((k) => same(k, key))
    const id = this.key(row)
    const points = (related: any) => {
      const held = related?.[this.field]
      return same(held, id) || (Array.isArray(held) && held.some((v) => same(v, id)))
    }
    if (points(next) || points(old)) return true
    // A change that does not say what it replaced matters where the old version is in the result.
    return !known && (!!this.folder || value.some((r: any) => same(r[this.query.definition.key], key)))
  }
  // The value after the changes of a commit, or `unread`.
  update(row: any, value: any, pass: Pass): unknown {
    const { folder, nested, query } = this
    const own = pass.changes.filter((c) => c.table === query.name && this.concerns(row, value, c))
    if (folder) {
      if (!own.length) return value
      const tally = tallies.get(value),
        next = tally && folder.move(tally, this.of(row), own)
      if (!next) return unread
      tallies.set(next, tally!)
      return next
    }
    if (!own.length && !nested) return value
    const old: any[] = this.kind === 'one' ? (value ? [value] : []) : value
    let next: any[] | undefined = old
    if (own.length)
      if (this.kind === 'many') next = applyChanges(this.of(row), old, own)
      else {
        const latest = new Map(own.map((c) => [identify(c.key), c])),
          { key: id } = query.definition
        const found = this.pick(row, (key) => {
          const change = latest.get(identify(key))
          if (!change) return old.find((related) => same(related[id], key))
          return change.deleted || !query.accepts(change.value) ? undefined : change.value
        })
        next = this.kind === 'one' ? (found ? [found] : []) : found
      }
    if (!next) return unread
    if (nested) next = nested.renew(old, next, pass)
    return next === old ? value : this.kind === 'one' ? next[0] : next
  }
}

// A query and what it adds to each of its rows.
class Tree {
  constructor(
    readonly query: Internal,
    readonly links: readonly Link[],
  ) {}
  // Reads relations into the rows that wait for them.
  static run(tx: IDBTransaction, jobs: Job[], done: () => void, fail: Fail, options: Options) {
    const groups = new Map<Link, any[]>()
    for (const { row, link } of jobs) {
      const rows = groups.get(link)
      if (rows) rows.push(row)
      else groups.set(link, [row])
    }
    all(
      [...groups].map(
        ([link, rows]) =>
          (then) =>
            link.load(
              tx,
              rows,
              (values) => {
                rows.forEach((row, i) => (row[link.name] = values[i]))
                then()
              },
              fail,
              options,
            ),
      ),
      options.serial,
      done,
    )
  }
  fill(tx: IDBTransaction, rows: any[], done: () => void, fail: Fail, options: Options) {
    const { links } = this
    // Give every row the same shape, whichever relation arrives first.
    for (const row of rows) for (const { name } of links) row[name] = undefined
    Tree.run(
      tx,
      rows.flatMap((row) => links.map((link) => ({ row, link }))),
      done,
      fail,
      options,
    )
  }
  explain() {
    return Object.fromEntries(this.links.map((link) => [link.name, link.explain()]))
  }
  // Brings the relations of rows up to date. Those that a commit wrote do not have any yet.
  renew(old: any[], rows: any[], pass: Pass) {
    const { links } = this,
      { key } = this.query.definition,
      active = links.filter((link) => pass.changes.some((c) => link.tables.includes(c.table)))
    if (rows === old && !active.length) return old
    let seen = pass.seen.get(links)
    if (!seen) pass.seen.set(links, (seen = new Map()))
    let changed = rows !== old
    const renewed = (row: any) => {
      const done = seen.get(row)
      if (done) {
        if (done !== row) changed = true
        return done
      }
      const fresh = pass.raw.has(row)
      const before = fresh ? old.find((r) => same(r[key], row[key])) : row
      let copy = row
      if (fresh) {
        copy = { ...row }
        for (const { name } of links) copy[name] = undefined
      }
      for (const link of fresh ? links : active) {
        const { name } = link
        // A row with the same key already has the related rows.
        let source = before
        if (fresh && !(before && same(link.key(before), link.key(row))))
          source = link.kind === 'one' ? old.find((r) => same(link.key(r), link.key(row))) : undefined
        const value = source ? link.update(row, source[name], pass) : link.initial(row)
        if (!fresh && value === row[name]) continue
        if (copy === row) copy = { ...row }
        if (value === unread) pass.jobs.push({ row: copy, link })
        else copy[name] = value
      }
      seen.set(row, copy)
      if (copy !== row) changed = true
      return copy
    }
    if (active.length) {
      const next = rows.map(renewed)
      return changed ? next : old
    }
    // No related table changed. Only the rows of this commit, already in a new array, need theirs.
    rows.forEach((row, i) => {
      if (pass.raw.has(row)) rows[i] = renewed(row)
    })
    return rows
  }
}

// `T` is the row with its relations and `E` the fields that `where` accepts.
export class Included<T, E = never> {
  readonly db: Database
  readonly name: string
  readonly definition: { key: string }
  readonly tables: readonly string[]
  // Identifies the query and its relations for live queries together with the name.
  readonly settings: { limit?: number; include: object }
  private readonly tree: Tree
  constructor(tree: object) {
    const { query, links } = (this.tree = tree as Tree)
    this.db = query.db
    this.name = query.name
    this.definition = query.definition
    this.tables = [...new Set([query.name, ...links.flatMap((link) => link.tables)])]
    const include = Object.fromEntries(links.map((link) => [link.name, link.identity]))
    this.settings = { ...query.settings, include }
  }
  where(equal: E): Included<T, E> {
    const { query, links } = this.tree
    return new Included(new Tree(query.where(equal as object), links))
  }
  matches(row: T) {
    return this.tree.query.matches(row)
  }
  compare(a: T, b: T) {
    return this.tree.query.compare(a, b)
  }
  explain() {
    return { ...this.tree.query.explain(), include: this.tree.explain() }
  }
  private load(query: Internal, options: Options & { page?: boolean; cursor?: Cursor }) {
    const { follow } = options
    return query.gather<{ rows: T[]; cursor?: Cursor; revision: number }>(
      follow ? [...this.tables, meta] : this.tables,
      (tx, next, _, fail, serial) =>
        guard(fail, () => {
          const clock = revisionOf(tx, fail, follow)
          query.select(
            storeOf(tx, query.name),
            guard(fail, ({ rows, cursor }) =>
              this.tree.fill(
                tx,
                rows,
                () => clock((revision) => next({ rows, cursor, revision })),
                fail,
                { ...options, serial },
              ),
            ),
            fail,
            options,
          )
        })(),
    )
  }
  async toArray(signal?: AbortSignal) {
    return (await this.load(this.tree.query, { signal })).rows
  }
  async first() {
    return (await this.load(this.tree.query.limit(1), {})).rows[0] as T | undefined
  }
  async page(cursor?: Cursor): Promise<Page<T>> {
    const found = await this.load(this.tree.query, { cursor, page: true })
    return { rows: found.rows, cursor: found.cursor }
  }
  follow(): Follower<T[]> {
    const { tree } = this,
      { query } = tree
    let data: T[] = [],
      turn = 0
    return {
      read: async (signal) => {
        turn++
        const { rows, revision } = await this.load(query, { signal, follow: true })
        signal?.throwIfAborted()
        data = rows
        return { data, revision }
      },
      apply: (commit, revision) => {
        // Each change is compared with each row. After a large commit a new read costs less.
        if (commit.length > 64 || commit.some((c) => c.key === undefined)) return
        const changes = latest(commit),
          own = changes.filter((c) => c.table === query.name),
          rows = applyChanges(query, data, own)
        if (!rows) return
        const pass: Pass = {
          changes,
          raw: new Set(changes.map((c) => c.value)),
          jobs: [],
          seen: new Map(),
        }
        const next = tree.renew(data, rows, pass) as T[],
          { jobs } = pass
        if (!jobs.length) return (data = next)
        // Only the database knows the relations of a new row. Read those and nothing else.
        const mine = ++turn,
          tables = new Set(jobs.flatMap(({ link }) => link.tables))
        return query
          .gather<number>([...tables, meta], (tx, done, _, fail, serial) =>
            guard(fail, () => {
              const clock = revisionOf(tx, fail, true)
              Tree.run(tx, jobs, () => clock(done), fail, { serial, follow: true })
            })(),
          )
          .then((found) => {
            // A later commit is already part of what was read, but not of the other rows.
            if (mine === turn && found === revision) return (data = next)
          })
      },
    }
  }
}
export function include<T, E, S extends Record<string, Fits<T>>>(
  query: Rows<T> & { where(equal: E): unknown },
  relations: S & Free<T, S>,
): Included<T & Related<S>, E>
export function include(query: object, relations: Record<string, Relation<any, any, any>>) {
  const inner = query instanceof Included ? (query as unknown as { tree: Tree }).tree : undefined,
    base = inner?.query ?? (query as Internal)
  const links = Object.entries(relations).map(
    ([name, relation]) => new Link(name, base.definition.key, relation),
  )
  return new Included<any, any>(new Tree(base, [...(inner?.links ?? []), ...links]))
}
