import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const expected =
  'idb-index,idb-abort,idb-cursor,idb-rollback,keys-1,keys-4,dexie-abort,react-hook,live-query,dexie-rollback'
export function complete({ checks, observed }) {
  return (
    Array.isArray(checks) &&
    checks.join(',') === expected &&
    observed?.step === 'dexie-rollback' &&
    ['raw', 'commit', 'idb', 'qs'].every((k) => observed[k] === '000|000|000') &&
    ['native', 'original', 'preview'].every((k) => observed[k] === 'next,old') &&
    observed.afterWrite === '000' &&
    observed.afterReopen === '000'
  )
}

const additional = [
  'core-independent',
  'core-rollback',
  'core-update',
  'core-reopen',
  'lf-read',
  'lf-callback',
  'lf-blob',
  'lf-rollback',
  'lf-localstorage',
  'kv-types',
  'kv-rollback',
  'kv-update',
  'kv-upgrade',
  'kv-reopen',
  'max-connections',
]

export function completeArchived({ checks, observed }) {
  return (
    Array.isArray(checks) &&
    additional.every((name, i) => checks[i] === name) &&
    complete({ checks: checks.slice(additional.length), observed })
  )
}

export function completeAll({ checks, observed }) {
  const current = ['live-cancel', 'portable-rollback', 'unicode-import', 'portable-blob']
  return (
    Array.isArray(checks) &&
    checks[additional.length - 1] === 'kv-settled' &&
    ['true', 'false'].includes(observed?.nativeBlobs) &&
    current.every((key, i) => checks[additional.length + 1 + i] === key) &&
    completeArchived({
      checks: checks
        .slice(0, additional.length - 1)
        .concat(checks[additional.length], checks.slice(additional.length + 1 + current.length)),
      observed,
    })
  )
}

export function completeCurrent({ checks, observed }) {
  const i = additional.length
  return (
    Array.isArray(checks) &&
    checks[i] === 'kv-compact' &&
    checks[i + 1] === 'kv-worker' &&
    observed?.compact === 'pass' &&
    observed.worker === 'ConstraintError' &&
    completeAll({ checks: checks.slice(0, i).concat(checks.slice(i + 2)), observed })
  )
}
export function latestReport(folder, device, buildId, inputs, prefix = 'database') {
  const entries = []
  for (const suffix of ['', '-failed']) {
    const file = join(folder, prefix + '-device-' + device + suffix + '.json')
    const stat = statSync(file, { throwIfNoEntry: false })
    if (!stat) continue
    const report = JSON.parse(readFileSync(file, 'utf8'))
    if (report.buildId !== buildId || Object.keys(inputs).some((k) => report.inputs?.[k] !== inputs[k]))
      continue
    entries.push({ report, time: Date.parse(report.receivedAt) || stat.mtimeMs })
  }
  return entries.sort((a, b) => b.time - a.time)[0]?.report
}
