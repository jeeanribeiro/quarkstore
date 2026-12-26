import { readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import {
  validCommitProfile,
  validWriterProfile,
  validTrace,
  validStartup,
  validLifecycle,
} from './check-commits.mjs'
import { complete as passed, core, features } from './phone-checks.js'

const [folder, session] = process.argv.slice(2)
if (!folder || !session)
  throw Error('Pass the device report directory and session printed by phones.mjs')
const read = (name) => JSON.parse(readFileSync(join(folder, name), 'utf8'))
const hash = createHash('sha256')
  .update(JSON.stringify(read('hashes.json')))
  .digest('hex')
const reports = readdirSync(folder)
  .filter((s) => s.startsWith('device-') && s.endsWith('.json'))
  .map(read)
  .filter((r) => r.session === session && r.hash === hash)
const phone = (r) => (/iPhone/.test(r.ua) ? 'iPhone' : /Android/.test(r.ua) ? 'Android' : 'Other')
const median = (list, signed = false) => {
  const values = [...list].sort((a, b) => a - b)
  if (!values.length || values.some((n) => !Number.isFinite(n) || (!signed && n < 0)))
    throw Error('Invalid timing series')
  return (values[(values.length - 1) >> 1] + values[values.length >> 1]) / 2
}
const mean = (values) => values.reduce((s, v) => s + v, 0) / values.length
const rounded = (n) => +n.toFixed(3)
const completed = new Set()
const timed = new Set()
const phases = ['setup', 'call', 'dispatch', 'schema', 'commit', 'success', 'wrapper', 'open', 'reopen']
function compare(samples, count = 8) {
  if (samples?.length !== count) return false
  const engines = count >= 18 ? ['native', 'quark', 'tracked'] : ['native', 'quark']
  const byEngine = engines.map((engine) => samples.filter((s) => s.engine === engine))
  if (!byEngine.every((list) => list.length === count / engines.length)) return false
  console.log(count !== 8 ? 'Top-level trials' : 'Frame trials', 'first open by phase, medians in ms')
  console.table(
    byEngine.map((list) => ({
      engine: list[0].engine,
      ...Object.fromEntries(phases.map((field) => [field, median(list.map((s) => s[field]))])),
    })),
  )
  const gaps = []
  if (count >= 18 && !validStartup(samples, count)) return false
  for (let i = 0; i < samples.length; i += engines.length) {
    const block = samples.slice(i, i + engines.length)
    if (!engines.every((name) => block.some((s) => s.engine === name))) return false
    gaps.push(
      block.find((s) => s.engine === 'quark').open - block.find((s) => s.engine === 'native').open,
    )
  }
  const values = byEngine.map((list) =>
    Object.fromEntries(phases.map((name) => [name, mean(list.map((s) => s[name]))])),
  )
  const [native, quark, tracked] = values
  console.table(
    values.map((s, i) => ({
      engine: engines[i],
      samples: byEngine[i].length,
      meanIncludingSetup: rounded(s.open + s.setup),
      medianIncludingSetup: rounded(median(byEngine[i].map((r) => r.open + r.setup))),
    })),
  )
  console.log('Fresh-origin arithmetic means in ms. Open excludes setup.')
  console.table(
    phases.map((name) => ({
      phase: name,
      native: rounded(native[name]),
      quark: rounded(quark[name]),
      delta: rounded(quark[name] - native[name]),
      ...(tracked && {
        tracked: rounded(tracked[name]),
        deltaTracked: rounded(quark[name] - tracked[name]),
      }),
    })),
  )
  console.log(
    'QuarkStore first-open wins',
    gaps.filter((gap) => gap < 0).length,
    'of',
    gaps.length,
    'with',
    gaps.filter((gap) => gap === 0).length,
    'ties',
  )
  console.log(
    'Paired QuarkStore minus native in ms',
    gaps.map((d) => +d.toFixed(2)),
  )
  const overhead = (q, n) => (n > 0 ? rounded(100 * (q / n - 1)) : null)
  const withoutFirst = byEngine.map((list) => mean(list.slice(1).map((s) => s.open)))
  console.table([
    {
      pairs: gaps.length,
      openPercent: overhead(quark.open, native.open),
      withSetupPercent: overhead(quark.setup + quark.open, native.setup + native.open),
      excludingFirstPairPercent: overhead(withoutFirst[1], withoutFirst[0]),
    },
  ])
  return true
}
for (const r of reports) {
  const device = phone(r)
  const peer = reports.find(
    (other) =>
      other.id === r.times.peer &&
      other.id !== r.id &&
      other.times.peer === r.id &&
      phone(other) !== device &&
      phone(other) !== 'Other',
  )
  const complete = passed(r) && peer && passed(peer)
  if (complete) completed.add(device)
  console.log(
    device,
    r.id,
    r.results.length + '/' + (core.length + (r.suite === 2 ? features.length : 0)),
    r.error || (complete ? 'paired' : 'waiting'),
    r.hidden ? 'backgrounded' : 'visible',
  )
  if (r.times.related) {
    const { size, samples, hidden, seconds } = r.times.related
    console.log(
      `Related rows next to Dexie with ${size} tasks, medians in ms. The run took ${seconds} s` +
        (hidden ? ' and the page was in the background for a part of it' : ''),
    )
    console.table(
      Object.entries(samples).map(([operation, series]) => ({
        operation,
        samples: series.quark.length,
        ...Object.fromEntries(
          Object.entries(series).map(([name, values]) => [name, rounded(median(values))]),
        ),
      })),
    )
  } else if (r.times.relatedError) console.log('Related rows were not measured:', r.times.relatedError)
  if (r.times.checks) {
    console.log('Duration of each check in ms, with its preparation. Nothing to compare it with.')
    console.table(
      Object.entries(r.times.checks).map(([check, ms]) => ({ check, ms, note: r.notes[check] })),
    )
  }
  if (r.times.firstOpen) {
    console.log('Suite database startup in ms. Separate from the paired trials.')
    console.table([r.times.firstOpen])
  }
  if (r.times.coldError) console.warn(r.times.coldError)
  const lifecycle = r.times.paired?.protocol === 8
  const extendedTrace = lifecycle || r.times.paired?.protocol === 7
  const traced = extendedTrace || r.times.paired?.protocol === 6
  const expected = traced ? 36 : 18
  const extended = r.times.top?.length === expected
  const top = !r.startup || compare(r.times.top, extended ? expected : 16)
  const compared = compare(r.times.cold) && top
  if (!r.times.paired) continue
  console.log(
    'First open / insert / page in ms',
    ...[r.times.open, r.times.insert150, r.times.page50].map((n) => n.toFixed(2)),
  )
  const data = r.times.paired.series
  const metrics = Object.keys(data.current)
  console.log('Mean latency and paired differences in ms. Positive changes are slower.')
  const protocol = r.times.paired.protocol
  const detailed = protocol === 5 || traced
  const pairs = extendedTrace ? 100 : detailed ? 40 : 24
  const validCommits = validCommitProfile(r.times.paired.commits, pairs)
  const validWriters = validWriterProfile(r.times.paired.writers, pairs, detailed)
  const modern = protocol === 3 || protocol === 4 || detailed
  const nativeControl = protocol === 2 || modern
  const validPhases =
    !traced ||
    (validTrace(r.times.paired.trace, protocol) &&
      (!lifecycle || validLifecycle(r.times.paired.lifecycle)))
  if (lifecycle && validPhases) {
    console.log(
      'Fresh files on one active origin, 40 samples per provider. Mean ms including all spikes.',
    )
    console.table(
      Object.entries(r.times.paired.lifecycle).map(([engine, rows]) => ({
        engine,
        ...Object.fromEntries(
          ['creation', 'dispatch', 'reopen', 'validated reopen'].map((field, i) => [
            field,
            rounded(mean(rows.map((row) => row[i]))),
          ]),
        ),
      })),
    )
  }
  if (traced && validPhases) {
    console.log('Separate diagnostic run, slowest commit per operation. Phase times in ms.')
    console.table(
      Object.entries(r.times.paired.trace.samples).flatMap(([engine, ops]) =>
        Object.entries(ops).map(([op, samples]) => {
          const [requests, start, issued, first, last, commit, end] = samples.reduce((x, y) =>
            x[6] > y[6] ? x : y,
          )
          return {
            engine,
            op,
            requests,
            before: start,
            transaction: rounded(issued - start),
            toFirst: rounded(first - issued),
            between: rounded(last - first),
            toCommit: rounded(commit - last),
            delivery: rounded(end - commit),
            total: end,
          }
        }),
      ),
    )
  }
  if ((protocol === 4 || detailed) && validCommits) {
    const { samples, broadcast } = r.times.paired.commits
    console.log(
      'Separate five-row control. Mean ms per row. Four independent commits or one transaction for Four. BroadcastChannel:',
      broadcast,
    )
    console.table(
      Object.entries(samples).map(([metric, group]) => ({
        metric,
        ...Object.fromEntries(Object.entries(group).map(([label, a]) => [label, rounded(mean(a))])),
      })),
    )
  }
  if (extended && validWriters) {
    console.log('One shared file with 150 rows. Mean ms per independent commit.')
    console.table(
      Object.entries(r.times.paired.writers.samples).map(([metric, group]) => ({
        metric,
        ...Object.fromEntries(Object.entries(group).map(([label, a]) => [label, rounded(mean(a))])),
      })),
    )
  }
  if (detailed && extended && validWriters && validCommits) {
    const tail = (group, scale = 1) =>
      Object.fromEntries(
        Object.entries(group).map(([name, values]) => [
          name,
          rounded(scale * [...values].sort((a, b) => a - b)[Math.ceil(0.95 * values.length) - 1]),
        ]),
      )
    console.log('p95 in milliseconds. Single-commit timings and full four-operation transactions.')
    console.table([
      ...Object.entries(r.times.paired.writers.individual).map(([metric, group]) => ({
        metric,
        samples: pairs * 4,
        ...tail(group),
      })),
      ...['putFour', 'updateFour'].map((metric) => ({
        metric,
        samples: pairs,
        ...tail(r.times.paired.commits.samples[metric], 4),
      })),
    ])
  }
  const providers = nativeControl ? ['current', 'previous', 'native'] : ['current', 'previous']
  if (
    complete &&
    compared &&
    (!detailed || extended) &&
    validPhases &&
    (!extended || (peer.times.top?.length === expected && validWriters)) &&
    !r.hidden &&
    r.times.paired.baseline &&
    peer.times.paired?.baseline === r.times.paired.baseline &&
    peer.times.paired?.protocol === protocol &&
    ((protocol !== 4 && !detailed) || validCommits) &&
    [
      'open',
      ...(nativeControl ? ['reopen'] : []),
      'insert150',
      'total150',
      'replace150',
      'update',
      'singlePut',
      ...(modern ? ['singleGet'] : []),
      'dense',
      'sparse',
      'page50',
    ].every((metric) => {
      const count = ['open', 'reopen', 'insert150', 'total150'].includes(metric)
        ? nativeControl
          ? 6
          : 4
        : modern
          ? 24
          : 12
      return providers.every(
        (label) =>
          data[label]?.[metric]?.length === count &&
          data[label][metric].every((n) => Number.isFinite(n) && n >= 0),
      )
    })
  )
    timed.add(device)
  console.table(
    metrics.map((metric) => {
      const values = data.current[metric],
        previous = data.previous?.[metric],
        native = data.native?.[metric]
      return {
        metric,
        samples: values.length,
        current: rounded(mean(values)),
        native: native && rounded(mean(native)),
        delta: native && rounded(mean(values) - mean(native)),
        pairedMedian:
          native &&
          rounded(
            median(
              values.map((v, i) => v - native[i]),
              true,
            ),
          ),
        nativeDeltaPercent:
          native && mean(native) > 0 ? rounded((mean(values) / mean(native) - 1) * 100) : undefined,
        winsAgainstNative: native && values.filter((v, i) => v < native[i]).length,
        previous: previous && rounded(mean(previous)),
        winsAgainstPrevious: previous && values.filter((v, i) => v < previous[i]).length,
      }
    }),
  )
}
console.log('Matching session', session, 'bundle', hash)
if (!completed.has('Android') || !completed.has('iPhone')) {
  console.error('Two complete cross-device reports are still required.')
  process.exitCode = 1
} else if (reports.every((r) => r.mode === 'checks')) {
  console.log('Every check passed on both phones. This session does not time single operations.')
} else if (!timed.has('Android') || !timed.has('iPhone')) {
  console.warn('Functional checks completed. Foreground paired performance evidence is incomplete.')
  process.exitCode = 2
}
