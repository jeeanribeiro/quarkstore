import type { Change } from './index.js'

type Query<T> = {
  definition: { key: string }
  settings: { limit?: number }
  matches(row: T): boolean
  compare(a: T, b: T): number
}
// The rows of a query after the changes of one commit, or undefined if it has to be read again.
// Returns the same array when none of the changes concerns it.
export function applyChanges<T>(query: Query<T>, rows: T[], changes: readonly Change[]) {
  const { key } = query.definition,
    limit = query.settings.limit ?? Infinity
  let data = rows
  for (const change of changes) {
    const id = change.key
    if (id === undefined) return
    const matches = !change.deleted && query.matches(change.value)
    // A known insertion cannot remove an existing row. For a known update
    // entirely outside this index range even the primary-key search is unnecessary.
    if (!matches && change.known && (change.old === undefined || !query.matches(change.old))) continue
    const pos =
      change.known && change.old === undefined
        ? -1
        : typeof id === 'number' || typeof id === 'string'
          ? data.findIndex((row) => (row as any)[key] === id)
          : data.findIndex((row) => indexedDB.cmp((row as any)[key], id) === 0)
    if (pos < 0 && !matches) continue
    if (data.length === limit && (!matches || query.compare(change.value, data[limit - 1]) > 0)) {
      if (pos < 0) continue
      // An unseen row could be the replacement. Never return a partial page.
      return
    }
    if (data === rows) data = rows.slice()
    if (pos >= 0) {
      if (matches && query.compare(data[pos], change.value) === 0) {
        data[pos] = change.value
        continue
      }
      data.splice(pos, 1)
    }
    if (matches) {
      let lo = 0,
        hi = data.length
      while (lo < hi) {
        const mid = (lo + hi) >>> 1
        if (query.compare(data[mid], change.value) < 0) lo = mid + 1
        else hi = mid
      }
      data.splice(lo, 0, change.value)
      if (data.length > limit) data.pop()
    }
  }
  return data
}
