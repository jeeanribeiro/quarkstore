import { readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs'
import { strict as assert } from 'node:assert'
const dir = 'site/public/lab/'
mkdirSync(dir, { recursive: true })
const summary = {}
const msKeys = ['encode', 'write', 'read', 'decode', 'total']
const metrics = [...msKeys, 'p95', 'bytes', 'heapDelta', 'wasmBytes']
const csv = [['engine', 'kind', 'inputBytes', 'method', 'rounds', ...metrics].join(',')]
const engineCsv = ['engine,operations,scenario,variant,rounds,p50,p95']
const freshCsv = ['engine,operations,scenario,variant,rounds,p50,p95']
const round = (n) => (n == null ? null : Math.round(n * 1000) / 1000)
const percentile = (list, p = 0.5) =>
  round(list.toSorted((a, b) => a - b)[Math.ceil(list.length * p) - 1])
for (const browser of ['chromium', 'firefox', 'webkit']) {
  function load(group) {
    const file = group + '-' + browser + '.json'
    copyFileSync('lab/results/' + file, dir + file)
    const data = JSON.parse(readFileSync(dir + file))
    assert.equal(data.engine, browser)
    return data
  }
  const run = load('codecs'),
    engine = load('engine')
  const rows = [],
    timings = []
  const n = run.opts.rounds
  for (const kind of ['catalog', 'binary'])
    for (const size of run.opts.sizes) {
      const methods =
        kind === 'catalog'
          ? ['native', 'utf8', 'lz4', 'zstd', 'msgpack', 'gzip']
          : ['native', 'lz4', 'zstd', 'gzip']
      for (const method of methods) {
        const data = run.rows.filter(
          (row) => row.kind === kind && row.size === size && row.method === method,
        )
        if (method === 'gzip' && !data.length) continue
        assert.equal(data.length, n)
        assert.equal(new Set(data.map((v) => v.round)).size, n)
        for (const row of data)
          for (const field of msKeys) assert(Number.isFinite(row[field]) && row[field] >= 0)
        const row = { kind, size, method, rounds: n }
        for (const key of metrics)
          row[key] =
            key === 'p95'
              ? percentile(
                  data.map((d) => d.total),
                  0.95,
                )
              : percentile(data.map((d) => d[key]))
        rows.push(row)
        csv.push([browser, kind, size, method, n, ...metrics.map((k) => row[k])].join(','))
      }
    }
  for (const scenario of [
    'getMany',
    'getAuto',
    'getSparse',
    'getOpaque',
    'setMany',
    'setAuto',
    'setManyRepeated',
    'setAutoRepeated',
    'setIndependent',
  ]) {
    const variants = {}
    for (const variant of scenario === 'setIndependent'
      ? ['rc2', 'rc3', 'candidate', 'localForage']
      : ['rc2', 'rc3', 'candidate']) {
      const data = engine.rows
        .filter((r) => r.scenario === scenario && r.variant === variant)
        .map((r) => r.ms)
      assert.equal(data.length, engine.config.rounds)
      assert(data.every((ms) => Number.isFinite(ms) && ms >= 0))
      const p50 = percentile(data),
        p95 = percentile(data, 0.95)
      variants[variant] = { p50, p95 }
      engineCsv.push(
        [
          browser,
          engine.config.n,
          scenario,
          variant === 'candidate' ? engine.packageVersion : variant,
          data.length,
          p50,
          p95,
        ].join(','),
      )
    }
    timings.push({ scenario, ...variants })
  }
  let fresh
  if (browser !== 'webkit') {
    const isolated = load('fresh')
    assert.equal(isolated.packageVersion, engine.packageVersion)
    assert.deepEqual(isolated.hash, engine.hash.slice(1))
    const timings = []
    for (const scenario of [
      'getSparse',
      'getOpaqueFirst',
      'getOpaqueWarm',
      'setMany',
      'setAuto',
      'setManyRepeated',
      'setAutoRepeated',
      'setIndependent',
    ]) {
      const variants = {}
      for (const id of ['rc3', 'candidate']) {
        const records = isolated.rows.filter((r) => r.variant === id)
        const times = records.map((r) => r[scenario])
        assert.equal(times.length, isolated.config.rounds)
        assert.equal(new Set(records.map((r) => r.round)).size, times.length)
        assert(times.every((ms) => Number.isFinite(ms) && ms >= 0))
        const p50 = percentile(times),
          p95 = percentile(times, 0.95)
        variants[id] = { p50, p95 }
        freshCsv.push(
          [
            browser,
            isolated.config.n,
            scenario,
            id === 'candidate' ? isolated.packageVersion : id,
            times.length,
            p50,
            p95,
          ].join(','),
        )
      }
      timings.push({ scenario, ...variants })
    }
    fresh = { timings, config: isolated.config }
  }
  summary[browser] = {
    fresh,
    rows,
    timings,
    config: engine.config,
    version: engine.version,
    platform: engine.platform,
    cpu: engine.cpu,
    codecVersion: run.packageVersion,
    sizes: run.sizes,
    startup: run.startup,
  }
}
writeFileSync(dir + 'summary.json', JSON.stringify(summary) + '\n')
writeFileSync(dir + 'codecs.csv', csv.join('\n') + '\n')
writeFileSync(dir + 'engine.csv', engineCsv.join('\n') + '\n')
writeFileSync(dir + 'fresh.csv', freshCsv.join('\n') + '\n')
console.log('Validated codec and storage results for three engines')
