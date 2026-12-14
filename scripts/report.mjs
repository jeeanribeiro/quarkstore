import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
const percentile = (v, q = 0.5) => v.toSorted((a, b) => a - b)[Math.ceil(v.length * q) - 1]
const rows = [
  'engine,version,kind,count,serial,chunk,method,rounds,write_p50_ms,write_p95_ms,read_p50_ms,read_p95_ms',
]
let failed = false
for (const engine of ['chromium', 'firefox', 'webkit']) {
  const db = JSON.parse(readFileSync('site/public/' + engine + '.json'))
  const key = db.scenarios.find((v) => v.kind === 'text' && v.count === 1000 && !v.serial)
  if (!key) throw Error('Missing baseline for ' + engine)
  const median = (method) => percentile(key.samples[method].write)
  const auto = median('localForage') / median('QuarkStore auto')
  const many = median('QuarkStore many') / median('idb-keyval')
  console.log(engine, db.version, 'LF/auto', auto.toFixed(2), 'many/idb-keyval', many.toFixed(2))
  if (!(auto >= 3 && many <= 1.25) || key.rounds < 15 || key.warmup < 2) failed = true
  for (const s of db.scenarios) {
    for (const [label, data] of Object.entries(s.samples)) {
      if (data.write.length !== s.rounds || data.read.length !== s.rounds) throw Error('Incomplete run')
      const times = [data.write, data.read].flatMap((list) =>
        [0.5, 0.95].map((p) => percentile(list, p).toFixed(3)),
      )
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
mkdirSync('site/public', { recursive: true })
writeFileSync('site/public/results.csv', rows.join('\n') + '\n')
if (failed && process.argv.includes('--gate'))
  throw Error('Performance target or minimum sample count missed. Inspect per-engine results.')
