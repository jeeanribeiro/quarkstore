import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
const pkg = JSON.parse(readFileSync('packages/quarkstore/package.json'))
const read = (file) => {
  const data = JSON.parse(readFileSync('lab/results/' + file + '.json'))
  assert.equal(data.packageVersion ?? data.version, pkg.version, file)
  return data
}
const digest = (...files) => {
  const h = createHash('sha256')
  for (const file of files) h.update(readFileSync('packages/quarkstore/dist/' + file))
  return h.digest('hex')
}
const core = 'quarkstore.global.js'
const globals = digest(core, 'quarkstore.sync.global.js')
const fake = read('random')
assert.equal(fake.hash, digest('engine.js', 'store.js', 'index.js'))
let calls = 0,
  rollbacks = 0
for (const { counts, processed } of fake.records) {
  const { rollback, ...ops } = counts
  assert.equal(
    Object.values(ops).reduce((a, b) => a + b, 0),
    processed,
  )
  calls += processed
  rollbacks += rollback
}
assert.equal(calls, fake.total)
assert.equal(calls, 2000000)
for (const id of ['chrome', 'firefox']) {
  const r = read('random-' + id)
  assert.equal(r.sha256, digest(core))
  assert.equal(r.total, r.bursts * r.size)
  assert.equal(r.operations.set + r.operations.get + r.operations.delete, r.total)
  assert.equal(r.total, 1000000)
  calls += r.total
  rollbacks += r.rollback
}
console.log({ calls, rollbacks })
for (const id of ['chrome', 'msedge', 'chromium', 'firefox', 'webkit']) {
  const r = read('resilience-' + id)
  assert.equal(r.digest, globals)
  assert.equal(r.concurrency.missing, 0)
  assert(r.interruption.rollback)
  assert(['old', 'new'].includes(r.interruption.worker))
  if (!['firefox', 'webkit'].includes(id)) {
    assert.equal(r.quota.error, 'QuotaExceededError')
    assert(r.quota.rollback && r.quota.recovered)
  }
}
const compiled = await build({
  entryPoints: ['packages/quarkstore/src/index.ts'],
  globalName: 'Current',
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2020',
  write: false,
})
const candidate = createHash('sha256').update(compiled.outputFiles[0].text).digest('hex')
const median = (arr) => {
  const sorted = arr.toSorted((a, b) => a - b)
  const m = Math.floor(sorted.length / 2)
  return Number(((sorted[m] + sorted[sorted.length - m - 1]) / 2).toFixed(3))
}
for (const engine of ['chromium', 'firefox', 'webkit']) {
  const reused = read('engine-' + engine)
  assert.equal(reused.hash.at(-1), candidate)
  if (engine === 'webkit') continue
  const sets = ['fresh', 'repeat'].map((s) => read(s + '-' + engine))
  const pairs = []
  for (const run of sets) {
    assert.deepEqual(run.hash, reused.hash.slice(1))
    assert.equal(run.config.rounds, 15)
    assert.equal(run.rows.length, 30)
    for (let round = 0; round < run.config.rounds; round++) {
      const lookup = (id) => run.rows.find((row) => row.round === round && row.variant === id)
      const before = lookup('rc3'),
        after = lookup('candidate')
      assert(before && after)
      pairs.push([before, after])
    }
  }
  const data = {}
  for (const name of Object.keys(pairs[0][0]).filter((k) => !['round', 'variant'].includes(k))) {
    const diff = pairs.map(([a, b]) => b[name] - a[name])
    assert(diff.every(Number.isFinite))
    data[name] = {
      rc3: median(pairs.map((p) => p[0][name])),
      rc4: median(pairs.map((p) => p[1][name])),
      pairedDelta: median(diff),
      wins: diff.filter((v) => v < 0).length,
      ties: diff.filter((v) => v === 0).length,
      losses: diff.filter((v) => v > 0).length,
    }
  }
  console.log(engine, pairs.length, 'paired trials')
  console.table(data)
}
