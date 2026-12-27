import {
  compileSingleRowExpression,
  getLoadSubsetDemandKey,
  IR,
  isNull,
  isUndefined,
  or,
  toBooleanPredicate,
  type LoadSubsetOptions,
} from '@tanstack/db'
import type { Query, Store } from '@quarkstore/db'

// Translates what TanStack DB asks for into queries of one table. A query may return more rows
// than the request, because live queries filter and sort again in memory. It never returns fewer.
type Expression = IR.BasicExpression
export type Row = Record<string, any>
export type Table = Store<any, any, any, any>
export type Nullable = Record<string, boolean | undefined>
/** A value that IndexedDB and TanStack DB compare in the same way. */
export type Value = string | number | Date
export type Range = { low: unknown; high: unknown; openLow?: boolean; openHigh?: boolean }
export type Condition = {
  /** Conditions with the same key accept the same rows. */
  key?: string
  test: (row: Row) => boolean
  // What an index can answer: the field has one of these values, a value in this range, or a list
  // with this element.
  field?: string
  values?: Value[]
  range?: Range
  element?: Value
}
export type Order = { field: string; desc: boolean }

export const comparable = (value: unknown): value is Value =>
  typeof value === 'string' ||
  (typeof value === 'number' && !Number.isNaN(value)) ||
  (value instanceof Date && !Number.isNaN(+value))

// IndexedDB puts dates after all numbers and text after all dates. TypeScript only allows a
// comparison with a value of the same type, so a range ends where the type does.
function sameType(value: Value): Range {
  if (typeof value === 'number') return { low: -Infinity, high: Infinity }
  if (typeof value === 'string') return { low: '', high: new ArrayBuffer(0), openHigh: true }
  return { low: new Date(-864e13), high: new Date(864e13) }
}
/** What comes after a value in this direction. */
export const after = (value: Value, desc: boolean): Range =>
  desc
    ? { ...sameType(value), high: value, openHigh: true }
    : { ...sameType(value), low: value, openLow: true }
/** What comes before a value in this direction, and the value itself. */
export const upTo = (value: Value, desc: boolean): Range =>
  desc ? { ...sameType(value), low: value } : { ...sameType(value), high: value, openHigh: false }
export function narrow(a: Range | undefined, b: Range): Range {
  if (!a) return b
  const low = indexedDB.cmp(a.low, b.low),
    high = indexedDB.cmp(a.high, b.high)
  const lower = low > 0 || (!low && a.openLow) ? a : b,
    upper = high < 0 || (!high && a.openHigh) ? a : b
  return { low: lower.low, openLow: lower.openLow, high: upper.high, openHigh: upper.openHigh }
}
function startingWith(prefix: string): Range {
  // Increment the last code unit that can be incremented.
  const base = prefix.replace(/\uffff+$/, '')
  if (!base) return { ...sameType(prefix), low: prefix }
  const next = String.fromCharCode(base.charCodeAt(base.length - 1) + 1)
  return { low: prefix, high: base.slice(0, -1) + next, openHigh: true }
}

const isField = (expression?: Expression): expression is IR.PropRef =>
  expression?.type === 'ref' && expression.path.length === 1
// Fields such as $synced belong to the collection. The table does not store them.
const isVirtual = (expression: Expression): boolean =>
  expression.type === 'ref'
    ? !!expression.path[0]?.startsWith('$')
    : expression.type === 'func' && expression.args.some(isVirtual)
const identify = (where: Expression) => getLoadSubsetDemandKey({ where })

const mirrored: Record<string, string> = { eq: 'eq', gt: 'lt', gte: 'lte', lt: 'gt', lte: 'gte' }
const ranges: Record<string, (value: Value) => Range> = {
  gt: (value) => after(value, false),
  gte: (value) => upTo(value, true),
  lt: (value) => after(value, true),
  lte: (value) => upTo(value, false),
}
function condition(expression: Expression): Condition {
  const evaluate = compileSingleRowExpression(expression)
  const plain: Condition = {
    key: identify(expression),
    test: (row) => toBooleanPredicate(evaluate(row)),
  }
  if (expression.type !== 'func') return plain
  const [left, right] = expression.args
  if (expression.name === 'in' && left?.type === 'val' && isField(right))
    return comparable(left.value) ? { ...plain, field: right.path[0], element: left.value } : plain
  const flipped = left?.type === 'val'
  const name = flipped ? mirrored[expression.name] : expression.name,
    ref = flipped ? right : left,
    constant = flipped ? left : right
  if (!name || !isField(ref) || constant?.type !== 'val') return plain
  const field = ref.path[0],
    { value } = constant
  if (name === 'in') {
    if (!Array.isArray(value)) return plain
    const values = value.filter((item) => item != null)
    return values.every(comparable) ? { ...plain, field, values } : plain
  }
  const prefix = name === 'like' && typeof value === 'string' && /^([^%_]*)%+$/.exec(value)
  if (prefix) return { ...plain, field, range: startingWith(prefix[1]) }
  if (name !== 'eq' && !ranges[name]) return plain
  // A comparison with null is true for no row.
  if (value == null) return { ...plain, field, values: [] }
  if (!comparable(value)) return plain
  return name === 'eq'
    ? { ...plain, field, values: [value] }
    : { ...plain, field, range: ranges[name](value) }
}
/** The conditions that every row of the result meets. */
export function conditions(where?: Expression): Condition[] {
  if (!where) return []
  if (where.type !== 'func' || where.name !== 'and') return isVirtual(where) ? [] : [condition(where)]
  const all = where.args.flatMap((part) => conditions(part))
  // TanStack DB asks for a date as the millisecond that starts with it.
  const [from, to] = all,
    low = from?.range?.low,
    high = to?.range?.high
  if (
    all.length === 2 &&
    from.field === to.field &&
    low instanceof Date &&
    high instanceof Date &&
    +high === +low + 1 &&
    !from.range!.openLow &&
    to.range!.openHigh
  )
    return [
      {
        key: identify(where),
        test: (row) => from.test(row) && to.test(row),
        field: from.field,
        values: [low],
      },
    ]
  return all
}
/** Whether all rows that meet the first conditions also meet the second. */
export const implies = (wanted: Condition[], others: Condition[]) =>
  others.every(({ key, field, test }) =>
    wanted.some(
      (item) =>
        item.key === key ||
        (field !== undefined &&
          item.field === field &&
          item.values?.every((value) => test({ [field]: value }))),
    ),
  )
/** Accepts the rows that an index on this field leaves out. */
export function lacking(field: string): Condition {
  const ref = new IR.PropRef([field])
  return {
    key: identify(or(isNull(ref), isUndefined(ref))),
    test: (row) => !comparable(row[field]),
  }
}

/** The leading order of a request for a part of the rows. Live queries sort by the other fields. */
export function ordering({ orderBy, limit }: LoadSubsetOptions) {
  const first = orderBy?.[0]
  if (!first || !isField(first.expression) || !(limit! < 1e9)) return
  const { direction, nulls, stringSort } = first.compareOptions
  return {
    field: first.expression.path[0],
    desc: direction === 'desc',
    nullsLast: nulls === 'last',
    lexical: stringSort === 'lexical',
  }
}
/** The value that a page starts after. Null stands for the rows without a value. */
export function position({ whereCurrent }: NonNullable<LoadSubsetOptions['cursor']>, field: string) {
  const [first, more] = conditions(whereCurrent)
  if (more) return
  if (first?.key === lacking(field).key) return null
  if (first?.field === field) return first.values?.[0]
}

/** The query for these rows, or undefined if no index can answer it. */
export function search(table: Table, wanted: Condition[], order?: Order, within?: Range) {
  const { key, indexes } = table.definition
  const indexed = (field: string, element = false) =>
    (field === key && !element) ||
    indexes.some(({ fields, multi }) => fields.includes(field) && !!multi === element)
  if (order && !indexed(order.field)) return
  const equal: Record<string, Value> = Object.create(null),
    lists = new Map<string, Value[]>(),
    limits = new Map<string, Range>(),
    rest: Condition[] = []
  if (order && within) limits.set(order.field, within)
  for (const item of wanted) {
    const { field, range, element } = item,
      values = element === undefined ? item.values : [element]
    if (field === undefined || !indexed(field, element !== undefined)) rest.push(item)
    else if (range) limits.set(field, narrow(limits.get(field), range))
    else if (values?.length === 1 && !(field in equal)) equal[field] = values[0]
    else if (values && values.length > 1 && !lists.has(field)) lists.set(field, values)
    else rest.push(item)
  }
  let query: Query<any, any, any> = table.where(equal)
  for (const [field, values] of lists) query = query.anyOf(field, values)
  for (const [field, { low, high, openLow, openHigh }] of limits)
    query = query.between(field, low, high, { openLow, openHigh })
  if (order) query = query.orderBy(order.field, order.desc ? 'desc' : 'asc')
  if (rest.length) query = query.filter((row) => rest.every(({ test }) => test(row)))
  try {
    return { query, requires: query.explain().requires }
  } catch {
    // It takes an index that the table does not have.
  }
}
/** The query for all rows that meet the conditions, also for those that an index leaves out. */
export function everything(
  table: Table,
  wanted: Condition[],
  nullable: Nullable,
): Query<any, any, any> {
  const found = search(table, wanted)
  if (found && !found.requires.some((field) => nullable[field])) return found.query
  return table.filter((row) => wanted.every(({ test }) => test(row)))
}
