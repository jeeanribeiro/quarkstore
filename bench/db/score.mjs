// Produce a reproducible review, keeping exploratory runs separate from the main panel.
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const dir = process.argv[2]
if (!dir)
  throw Error(
    'Pass the directory containing matrix, clock, volume, shared, control, atomic, live and sizes.json.',
  )
const read = (path) => JSON.parse(readFileSync(join(dir, path), 'utf8'))
const panel = (name, ref = 'dexie') => read(name + '/summary.json').filter((r) => r.baseline === ref)
const trials = (name) => panel(name).filter((r) => r.pairs === 100 && r.size === 1000)

const key = (r) => [r.name, r.context, r.operation].join('/')
function loadPanel(prefix = '') {
  const all = trials(prefix + 'matrix')
  const precise = trials(prefix + 'clock')
  const replacements = new Map(precise.map((r) => [key(r), r]))
  assert.equal(all.length, 110)
  assert.equal(new Set(all.map(key)).size, 110)
  assert.equal(precise.length, 22)
  assert.equal(replacements.size, 22)
  const files = new Map()
  for (const r of all) {
    if (!files.has(r.file)) files.set(r.file, read(prefix + 'matrix/' + r.file))
    const raw = files.get(r.file)
    assert.equal(raw.name, r.name)
    assert.equal(raw.version, r.version)
    if (r.name === 'firefox') assert.equal(replacements.get(key(r))?.version, r.version)
    assert.ok(Number.isFinite(r.ratio) && r.ratio > 0)
  }
  for (const file of new Set(precise.map((r) => r.file))) {
    const isolated = read(prefix + 'clock/' + file)
    assert.ok(isolated.isolated)
    assert.equal(isolated.hash, files.get(file).hash)
  }
  return {
    all,
    files,
    strict: all.filter((r) => !r.timerFloorPairs),
    sensitive: all.map((r) => replacements.get(key(r)) ?? r),
  }
}
const { all, files, strict, sensitive } = loadPanel()
const repeat = existsSync(join(dir, 'independent/clock/summary.json'))
  ? loadPanel('independent/')
  : undefined
if (repeat) {
  assert.deepEqual(repeat.all.map(key).sort(), all.map(key).sort())
  for (const [file, raw] of files) {
    const other = repeat.files.get(file)
    assert.equal(other.hash, raw.hash)
    assert.equal(other.version, raw.version)
  }
}
const volume = panel('volume'),
  shared = panel('shared'),
  control = panel('control'),
  live = panel('live', 'previous')
const sizes = read('sizes.json')
const pct = (n) => (n * 100).toFixed(1) + '%'
const value = (n) => Number(n.toFixed(3))
const geo = (list, metric = 'ratio') => {
  assert.ok(list.length)
  return Math.exp(list.reduce((v, row) => v + Math.log(row[metric]), 0) / list.length)
}
const over = (list) => list.filter((r) => r.ratio > 1.03).sort((a, b) => b.ratio - a.ratio)
let text = '# QuarkStore DB benchmark review\n\n'
function table(columns, rows) {
  text += '| ' + columns.join(' | ') + ' |\n|' + columns.map(() => '---').join('|') + '|\n'
  for (const row of rows) text += '| ' + row.join(' | ') + ' |\n'
  text += '\n'
}
const breakdown = (label, items) => [
  label,
  items.length,
  pct(1 - geo(items)),
  pct(1 - geo(items, 'ratioOfMeans')),
  over(items).length,
  items.filter((r) => r.low > 1.03).length,
]
text +=
  '## Latency against Dexie\n\nThe primary panel uses 100 paired observations per operation, 1,000 records, five browsers, page and worker. Each scenario has equal weight. Positive savings mean lower latency. The second estimate takes the geometric mean of ratios of arithmetic means. The targets are at least 30% lower latency overall and no individual slowdown over 3%.\n\n'
table(
  ['Panel', 'Cases', 'Savings', 'Means estimate', 'Over 3%', 'Lower bound over 3%'],
  [
    breakdown('All scenarios', all),
    breakdown('No timer floor', strict),
    breakdown(
      'No timer floor or consecutive reads',
      strict.filter((r) => r.operation !== 'dense'),
    ),
    breakdown('Isolated Firefox substituted', sensitive),
    ...(repeat
      ? [
          breakdown('Independent repeat', repeat.all),
          breakdown('Repeat without timer floor', repeat.strict),
          breakdown(
            'Repeat without timer floor or consecutive reads',
            repeat.strict.filter((r) => r.operation !== 'dense'),
          ),
          breakdown('Repeat with isolated Firefox', repeat.sensitive),
        ]
      : []),
    ...[...new Set(all.map((r) => r.name))].map((name) =>
      breakdown(
        name,
        all.filter((r) => r.name === name),
      ),
    ),
  ],
)
text +=
  'Timer-floor sensitivity excludes the entire scenario if either side recorded a clamped tick. The Firefox control replaces both Firefox contexts with runs using cross-origin isolation. It uses the same browser version and workload bundle. Both panels include all other browsers unchanged. The intervals below are per-case paired bootstrap estimates, with no correction for multiple comparisons.\n\n'
const cases = (rows) =>
  table(
    [
      'Browser',
      'Context',
      'Records',
      'Operation',
      'DB p50 ms',
      'Reference p50 ms',
      'DB p95 ms',
      'Latency change',
      '95% interval',
      'Wins',
      'Floor pairs',
    ],
    rows.map((r) => [
      r.name,
      r.context,
      r.size,
      r.operation,
      value(r.p50),
      value(r.base),
      value(r.p95),
      pct(r.ratio - 1),
      pct(r.low - 1) + ' to ' + pct(r.high - 1),
      r.wins + '/' + r.pairs,
      r.timerFloorPairs,
    ]),
  )
text += '## Cases over the 3% limit in the primary panel\n\n'
cases(over(all))
text += '## Cases over the limit with the Firefox control\n\n'
cases(over(sensitive))
if (repeat) {
  text +=
    '## Independent repeat\n\nThe second run uses the same bundle hashes and browser versions. The first table lists all slowdowns above the limit. The next table uses the separate high-precision Firefox run.\n\n'
  cases(over(repeat.all))
  cases(over(repeat.sensitive))
  text += '## Repeated WebKit page results\n\n'
  cases(repeat.all.filter((r) => r.name === 'webkit' && r.context === 'page'))
}
text += '## WebKit page batches and point reads\n\n'
cases(
  all.filter(
    (r) =>
      r.name === 'webkit' && r.context === 'page' && ['bulk', 'sparse', 'dense'].includes(r.operation),
  ),
)
text +=
  '## One million rows\n\nThe first table uses separate database files. The second uses a shared physical store to examine sensitivity to the layout.\n\n'
cases(volume.filter((r) => r.size === 1e6))
cases(shared.filter((r) => r.size === 1e6))
if (existsSync(join(dir, 'index-control/summary.json'))) {
  const indexed = panel('index-control').filter((r) => r.size === 1e6)
  assert.equal(indexed.length, 12)
  assert.ok(indexed.every((r) => r.pairs === 100))
  text +=
    '## Shared indexes and key ranges at one million rows\n\nThese additional 100-pair runs use a single database for all four readers. Each provider must return the expected 50 row IDs in order. File layout and cache pressure differ from the separate-file runs. [Raw comparisons](index-control/summary.json)\n\n'
  cases(indexed)
}
text +=
  '## Separate committed write checks\n\nEach put or update sample uses four independent commits. The reference is Dexie.\n\n'
cases(control)
text +=
  '## Live queries against the saved build\n\nEach case checks ten subscribers and a complete 50-row result. The reference is the source snapshot taken before these changes.\n\n'
cases(live)
text +=
  '## Bytes transferred\n\nEach row includes all exports of the listed entry points. The gzip budgets are 5,000 bytes for DB and 7,000 bytes for DB with live queries.\n\n'
table(
  ['Entry', 'Bundler', 'Minified', 'Gzip', 'Brotli'],
  Object.entries(sizes).flatMap(([name, entries]) =>
    Object.entries(entries).map(([tool, s]) => [name, tool, s.min, s.gzip, s.brotli]),
  ),
)
text += '## Evidence\n\n'
for (const name of [
  'matrix',
  'clock',
  'volume',
  'shared',
  'atomic',
  'control',
  'live',
  ...(repeat ? ['independent/matrix', 'independent/clock'] : []),
])
  text += '- [' + name + '](' + name + '/summary.json)\n'
text +=
  '- [Bundle measurements](sizes.json)\n\nBrowser measurements do not establish physical phone performance. Each mobile run needs its own session and validation.\n'
writeFileSync(join(dir, 'score.md'), text)
console.log(text.slice(0, text.indexOf('Timer-floor')))
