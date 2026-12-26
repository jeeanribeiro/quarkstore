// The checks of a complete phone run. The page runs them, and the rehearsal and the report look for
// each one by name. Sessions of 1.1.0 and earlier have the core checks only.
export const core = [
  'Indexed page',
  'Reopen',
  'Worker commit',
  'Reactive top 50',
  'Migration',
  'Worker compression and restore',
  'Network loss and durable outbox',
  'Reconnect',
  'Verified attachment',
  'Shared workspace and peer file',
]
export const features = [
  'Queries',
  'Update callbacks',
  'Transactions',
  'Errors name the field',
  'Lost connections',
  'Exact values in a backup',
  'Related rows and totals',
  'Live results after 40 edits',
  'Large results in batches',
  '500 live queries',
  'Rules for each row',
]
export const complete = (report) =>
  !report.error &&
  (report.suite === 2
    ? [...core, ...features].every((name) => report.results.includes(name))
    : report.results.length === core.length)
