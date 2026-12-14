import { appendFileSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
const args = process.argv.slice(2)
const archive = args.includes('--archive')
const primary = args.includes('--primary') || archive
const current = JSON.parse(readFileSync('packages/quarkstore/package.json')).version
const engines = ['chromium', 'firefox', 'webkit']
const summary = [
  '## QuarkStore ' + current + ' · concurrent writes and reads',
  'Median and p95 in ms for the whole group. Lower is faster. Single writes and atomic batches have different rollback guarantees.',
  '',
  '| Engine | Records | Method | Write p50 | Write p95 | Read p50 | Read p95 |',
  '| --- | ---: | --- | ---: | ---: | ---: | ---: |',
]
const percentile = (v, q = 0.5) => v.toSorted((a, b) => a - b)[Math.ceil(v.length * q) - 1]
const rows = [
  'engine,version,kind,count,serial,chunk,method,rounds,write_p50_ms,write_p95_ms,read_p50_ms,read_p95_ms',
]
let failed = false
let platform
for (const engine of engines) {
  const db = JSON.parse(readFileSync((primary ? 'primary-' : 'artifacts/matrix/') + engine + '.json'))
  assert.equal(db.engine, engine)
  const compact = primary && engine === 'webkit' && db.scenarios[0]?.count === 100
  const key = db.scenarios.find(
    (v) => v.kind === 'text' && v.count === (compact ? 100 : 1000) && !v.serial,
  )
  if (!key) throw Error('Missing baseline for ' + engine)
  if (primary) {
    platform ??= db.platform
    assert.equal(db.platform, platform, 'Keep platforms in separate benchmark runs')
    assert.equal(db.quarkstore, current)
    assert.equal(
      db.runnerSha256,
      createHash('sha256').update(readFileSync('site/public/bench.js')).digest('hex'),
    )
    assert.equal(db.scenarios.length, 1)
    assert.equal(key.chunk, key.count)
    assert.equal(key.rounds, 15)
    assert.equal(key.warmup, 2)
    for (const name of [
      'localForage',
      'localForage + plugins',
      'Dexie',
      'IndexedDB',
      'idb-keyval',
      'QuarkStore',
      'QuarkStore auto',
      'QuarkStore many',
      'QuarkStore compat auto',
    ])
      assert.ok(key.samples[name], 'Missing ' + name)
  }
  const median = (method) => percentile(key.samples[method].write)
  const auto = median('localForage') / median('QuarkStore auto')
  const many = median('QuarkStore many') / median('idb-keyval')
  console.log(engine, db.version, 'LF/auto', auto.toFixed(2), 'many/idb-keyval', many.toFixed(2))
  if (compact || !(auto >= 3 && many <= 1.25) || key.rounds < 15 || key.warmup < 2) failed = true
  for (const s of db.scenarios) {
    for (const [label, data] of Object.entries(s.samples)) {
      for (const times of [data.write, data.read]) {
        assert.equal(times.length, s.rounds)
        assert.ok(
          times.every((v) => Number.isFinite(v) && v >= 0),
          'Invalid timing',
        )
      }
      const times = [data.write, data.read].flatMap((list) =>
        [0.5, 0.95].map((p) => percentile(list, p).toFixed(3)),
      )
      if (primary) summary.push('| ' + [engine, s.count, label, ...times].join(' | ') + ' |')
      rows.push(
        [
          engine,
          db.version,
          s.kind,
          s.count,
          s.serial,
          s.chunk ?? s.count,
          label,
          s.rounds,
          ...times,
        ].join(','),
      )
    }
  }
}
const csv = rows.join('\n') + '\n'
writeFileSync(primary ? 'primary-results.csv' : 'artifacts/matrix/results.csv', csv)
if (primary) {
  summary.push(
    '',
    failed
      ? 'Performance or sample targets missed. Review individual engines.'
      : 'Performance targets met.',
  )
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join('\n') + '\n')
  if (archive) {
    assert.equal(current, '1.0.0-rc.4', 'Choose a new archive directory for the next release')
    assert.ok(['linux', 'win32'].includes(platform), 'Choose a dedicated archive for this platform')
    const dir = platform === 'linux' ? 'site/public/rc4/linux/' : 'site/public/rc4/'
    mkdirSync(dir, { recursive: true })
    for (const engine of engines) copyFileSync('primary-' + engine + '.json', dir + engine + '.json')
    writeFileSync(dir + 'results.csv', csv)
  }
}
if (failed && process.argv.includes('--gate'))
  throw Error('Performance target or minimum sample count missed. Inspect per-engine results.')
