import type { Change, Database, Field, Follower } from './index.js'
import {
  cmp,
  guard,
  identify,
  meta,
  revisionOf,
  same,
  storeOf,
  synchronous,
  valid,
  type Fail,
  type Internal,
  type Rows,
} from './internal.js'

type Key = IDBValidKey
type NumberField<T> = {
  [K in keyof T]-?: NonNullable<T[K]> extends number ? K : never
}[keyof T] &
  string
// `V` are the values that the functions get after the row.
type Values = readonly unknown[]
type Numbers<T, V extends Values> =
  NumberField<T> | ((row: T, ...values: V) => number | null | undefined)
type Keys<T, V extends Values> = Field<T> | ((row: T, ...values: V) => Key | null | undefined)
export type Measure<T, V extends Values = []> =
  | 'count'
  | { sum: Numbers<T, V> }
  | { average: Numbers<T, V> }
  | { min: Keys<T, V> }
  | { max: Keys<T, V> }
type Measured<T, M> = M extends 'count' | { sum: unknown }
  ? number
  : M extends { average: unknown }
    ? number | undefined
    : M extends { min: infer S } | { max: infer S }
      ? | (S extends (...args: any[]) => infer R
            ? NonNullable<R>
            : S extends keyof T
              ? NonNullable<T[S]>
              : never)
        | undefined
      : never
type Name<T> = keyof T & string
type By<T, V extends Values = []> =
  Name<T> | readonly Name<T>[] | { [column: string]: Name<T> | ((row: T, ...values: V) => unknown) }
type Element<V> = V extends readonly (infer E)[] ? E : V
type Column<T, S> = S extends (...args: any[]) => infer R
  ? Element<R>
  : S extends keyof T
    ? Element<T[S]>
    : never
type Columns<T, B> = B extends string
  ? { [K in B]: Column<T, K> }
  : B extends readonly (infer K extends string)[]
    ? { [P in K]: Column<T, P> }
    : { [K in keyof B]: Column<T, B[K]> }
type Flat<T> = { [K in keyof T]: T[K] }
type Totals<T, M> = { [K in keyof M]: Measured<T, M[K]> }

type Getter = (row: any, ...values: any[]) => unknown
const getter = (source: string | Getter, values: Values): Getter =>
  typeof source !== 'function'
    ? (row) => row[source]
    : (row) => {
        const value = source(row, ...values)
        synchronous(value)
        return value
      }

// Adds to an exact sum kept as parts that do not overlap (Shewchuk). Taking a number out again
// leaves nothing behind, so a total that follows thousands of edits equals a fresh one.
function accumulate(parts: number[], x: number) {
  let n = 0
  for (let y of parts) {
    if (Math.abs(x) < Math.abs(y)) [x, y] = [y, x]
    const high = x + y,
      low = y - (high - x)
    // Beyond the largest number a sum is infinite, as it is with `+`.
    if (low && Number.isFinite(high)) parts[n++] = low
    x = high
  }
  parts.length = n
  if (x) parts.push(x)
}
// Rounds the exact sum once. The order of the additions does not change the outcome.
function rounded(parts: number[]) {
  let n = parts.length - 1,
    high = parts[n] ?? 0,
    low = 0
  while (n > 0 && !low) {
    const x = high,
      y = parts[--n]
    high = x + y
    low = y - (high - x)
  }
  // Half way between two numbers, the next part decides.
  if (n > 0 && low < 0 === parts[n - 1] < 0) {
    const y = low * 2,
      x = high + y
    if (y === x - high) high = x
  }
  return high
}

// One measure of one group. A cell that cannot take a row out returns false.
type Cell = { change(row: any, sign: number): boolean | void; value(): unknown }
function cell(measure: Measure<any, any>, values: Values): Cell {
  let n = 0
  if (measure === 'count') return { change: (_, sign) => void (n += sign), value: () => n }
  const [kind, source] = Object.entries(measure)[0] as [string, string | Getter]
  const pick = getter(source, values)
  if (kind === 'sum' || kind === 'average') {
    const parts: number[] = []
    // Integers add up exactly without any parts.
    let whole = 0
    const sum = () => {
      if (!parts.length) return whole
      const all = [...parts]
      accumulate(all, whole)
      return rounded(all)
    }
    return {
      change(row, sign) {
        const x = pick(row) as number
        if (!Number.isFinite(x)) return
        n += sign
        const next = whole + sign * x
        if (Number.isSafeInteger(x) && Number.isSafeInteger(next)) {
          whole = next
          return
        }
        accumulate(parts, sign * x)
        // Nobody knows what an infinite sum leaves behind.
        if (sign < 0 && Math.abs(parts.at(-1)!) === Infinity) return false
      },
      value: () => (kind === 'sum' ? sum() : n ? sum() / n : undefined),
    }
  }
  if (kind !== 'min' && kind !== 'max')
    throw Error('Unknown measure ' + kind + '. Use count, sum, average, min or max')
  let best: Key | undefined
  return {
    change(row, sign) {
      const x = pick(row)
      if (!valid(x)) return
      const order = best === undefined ? 1 : cmp(x, best) * (kind === 'min' ? -1 : 1)
      if (sign > 0) {
        if (order > 0) {
          best = x
          n = 1
        } else if (!order) n++
      } else if (!order && !--n) return false
    },
    value: () => best,
  }
}

type Group = {
  columns: unknown[]
  rows: number
  cells: Cell[]
  // Changed since the last result.
  touched?: boolean
  row?: Record<string, unknown>
  // An extreme left and only the database knows the next one.
  lost?: boolean
}
// Keys sort like an index. Anything else, such as a missing value or a boolean, follows them.
function order(a: Group, b: Group) {
  for (let i = 0; i < a.columns.length; i++) {
    const x = a.columns[i],
      y = b.columns[i],
      known = valid(x)
    if (known !== valid(y)) return known ? -1 : 1
    const diff = known ? cmp(x, y as Key) : cmp(identify(x), identify(y))
    if (diff) return diff
  }
  return 0
}
// The names of the group columns and the value that each one takes from a row.
function columnsOf(by: By<any, any>, values: Values): [string, Getter][] {
  const columns: [string, string | Getter][] =
    typeof by === 'string'
      ? [[by, by]]
      : Array.isArray(by)
        ? by.map((name: string) => [name, name])
        : Object.entries(by as object)
  return columns.map(([name, source]) => [name, getter(source, values)])
}
export class Tally {
  // Plain values of a single column find their group directly. Others need a text of their own.
  private plain = new Map<unknown, Group>()
  private groups = new Map<string, Group>()
  private sorted: Group[] = []
  private touched: Group[] = []
  private data: unknown
  constructor(
    private readonly measures: [string, Measure<any, any>][],
    private readonly values: Values,
    private readonly columns?: [string, Getter][],
  ) {
    // Without groups there is always one result, also for no rows.
    if (!columns) this.touch(this.group([]))
  }
  private cells() {
    return this.measures.map(([, measure]) => cell(measure, this.values))
  }
  private group(columns: unknown[]) {
    const [value] = columns,
      single = columns.length === 1,
      plain = single && typeof value !== 'object' && typeof value !== 'function',
      groups: Map<unknown, Group> = plain ? this.plain : this.groups,
      id = plain ? value : identify(single ? value : columns)
    let group = groups.get(id)
    if (!group) {
      group = { columns, rows: 0, cells: this.cells() }
      groups.set(id, group)
      this.sorted.push(group)
    }
    return group
  }
  private touch(group: Group) {
    if (group.touched) return
    group.touched = true
    this.touched.push(group)
  }
  // Adds a row to its groups or takes it out. The common cases allocate nothing for each row.
  change(row: unknown, sign: number) {
    const { columns } = this
    if (!columns) return this.count(this.sorted[0], row, sign)
    if (columns.length === 1) {
      const value = columns[0][1](row)
      if (typeof value !== 'object')
        return this.count(this.plain.get(value) ?? this.group([value]), row, sign)
    }
    // An array puts the row in the group of each distinct element, like a multi-entry index.
    let keys: unknown[][] = [[]]
    for (const [, pick] of columns) {
      const value = pick(row)
      if (Array.isArray(value)) {
        const values = new Map(value.map((v) => [identify(v), v]))
        keys = keys.flatMap((key) => Array.from(values.values(), (v) => [...key, v]))
      } else for (const key of keys) key.push(value)
    }
    for (const key of keys) this.count(this.group(key), row, sign)
  }
  private count(group: Group, row: unknown, sign: number) {
    this.touch(group)
    group.rows += sign
    const { cells } = group
    for (let i = 0; i < cells.length; i++) if (cells[i].change(row, sign) === false) group.lost = true
    // Without rows there are no extremes to look for.
    if (!group.rows) {
      group.cells = this.cells()
      group.lost = false
    }
  }
  // Undefined if only a new read can tell. Whatever kept its value also keeps its identity.
  result() {
    if (this.touched.some((group) => group.lost)) return
    let changed = !this.data,
      moved = false
    for (const group of this.touched) {
      group.touched = false
      const row: Record<string, unknown> = {},
        gone = this.columns && !group.rows
      this.columns?.forEach(([name], i) => (row[name] = group.columns[i]))
      this.measures.forEach(([name], i) => (row[name] = group.cells[i].value()))
      if (gone || !group.row) moved = true
      else if (Object.keys(row).every((k) => same(row[k], group.row![k]))) continue
      group.row = row
      changed = true
    }
    this.touched = []
    if (moved && this.columns) {
      for (const groups of [this.plain, this.groups])
        for (const [id, group] of groups) if (!group.rows) groups.delete(id as string)
      this.sorted = this.sorted.filter((group) => group.rows).sort(order)
    }
    if (changed) {
      const rows = this.sorted.map((group) => group.row)
      this.data = this.columns ? rows : rows[0]
    }
    return this.data
  }
}

// `R` is the result and `E` the fields that `where` accepts.
export class Summary<R, E = never> {
  readonly db: Database
  readonly name: string
  readonly tables: readonly string[]
  // Identifies the summary for live queries together with its name.
  readonly settings: object
  private readonly query: Internal
  private readonly create: () => Tally
  constructor(
    query: Rows<any>,
    readonly measures: Record<string, Measure<any, any>>,
    readonly by?: By<any, any>,
    readonly values: Values = [],
  ) {
    this.query = query as Internal
    // An included query reads several tables. A summary follows the rows of one.
    if (!this.query.select) throw Error('Summarize the rows before including relations')
    this.db = this.query.db
    this.name = query.name
    this.tables = [query.name]
    this.settings = { ...query.settings, measures, by, values }
    const list = Object.entries(measures)
    const columns = by && columnsOf(by, values)
    for (const [name] of columns || [])
      if (Object.hasOwn(measures, name)) throw Error(name + ' names both a group and a measure')
    // Report an unknown measure where it is declared.
    list.forEach(([, measure]) => cell(measure, values))
    this.create = () => new Tally(list, values, columns || undefined)
  }
  where(equal: E): Summary<R, E> {
    return new Summary(this.query.where(equal as object), this.measures, this.by, this.values)
  }
  // How the rows are found, as for any query.
  explain() {
    return this.query.explain()
  }
  // Puts the rows of a query into a new tally.
  private fold(
    tx: IDBTransaction,
    query: Internal,
    done: (tally: Tally) => void,
    fail: Fail,
    signal?: AbortSignal,
  ) {
    const tally = this.create(),
      store = storeOf(tx, query.name)
    // An index can count without reading its rows.
    if (!this.by && Object.values(this.measures).every((measure) => measure === 'count'))
      query.select(
        store,
        guard(fail, ({ total }) => {
          tally.change(undefined, Math.min(total, query.settings.limit ?? total))
          done(tally)
        }),
        fail,
        { signal, count: true },
      )
    else
      query.select(
        store,
        guard(fail, () => done(tally)),
        fail,
        { signal, each: (row) => tally.change(row, 1) },
      )
  }
  // The result after some changes, or undefined if only a new read can tell.
  private move(tally: Tally, query: Internal, changes: readonly Change[]) {
    // With a limit, a row that leaves lets in one that nobody has seen.
    if (query.settings.limit) return
    for (const { known, old, value, deleted } of changes) {
      if (!known) return
      // Add the new version first. A repeated extreme then survives losing the old one.
      if (!deleted && query.matches(value)) tally.change(value, 1)
      if (old !== undefined && query.matches(old)) tally.change(old, -1)
    }
    return tally.result() as R | undefined
  }
  private load(signal?: AbortSignal, follow = false) {
    const { query, name } = this
    return query.gather<{ tally: Tally; revision: number }>(
      follow ? [name, meta] : [name],
      (tx, next, _, fail) =>
        guard(fail, () => {
          // A total must not count a commit twice that this snapshot already includes.
          const clock = revisionOf(tx, fail, follow)
          this.fold(tx, query, (tally) => clock((revision) => next({ tally, revision })), fail, signal)
        })(),
    )
  }
  async read(signal?: AbortSignal): Promise<R> {
    return (await this.load(signal)).tally.result() as R
  }
  follow(): Follower<R> {
    let tally: Tally
    return {
      read: async (signal) => {
        const loaded = await this.load(signal, true)
        signal?.throwIfAborted()
        tally = loaded.tally
        return { data: tally.result() as R, revision: loaded.revision }
      },
      apply: (changes) => this.move(tally, this.query, changes),
    }
  }
}
// What a query has to offer. An included query reads several tables and has no count of its own.
type Source<T, E> = Rows<T> & { where(equal: E): unknown; count(): Promise<number> }
// Live results tell two functions apart by their source and by `values`, not by what they capture.
export function summarize<
  T,
  E,
  M extends Record<string, Measure<T, V>>,
  B extends By<T, V>,
  const V extends Values = [],
>(
  query: Source<T, E>,
  measures: M,
  options: { by: B; values?: V },
): Summary<Flat<Columns<T, B> & Totals<T, M>>[], E>
export function summarize<T, E, M extends Record<string, Measure<T, V>>, const V extends Values = []>(
  query: Source<T, E>,
  measures: M,
  options?: { values?: V },
): Summary<Totals<T, M>, E>
export function summarize(
  query: Rows<any>,
  measures: Record<string, Measure<any, any>>,
  { by, values }: { by?: By<any, any>; values?: Values } = {},
) {
  return new Summary<any, any>(query, measures, by, values)
}
