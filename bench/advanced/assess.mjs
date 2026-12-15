// A diagnostic comparison of complete paired trials. Never pool times from
// different browsers. Keep the p95s and the slower rows in the report.
import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { basename, dirname } from 'node:path'
const files = process.argv.slice(2)
assert(files.length, 'Pass at least one paired results file')
const p = (values, q) => values.toSorted((a, b) => a - b)[Math.ceil(q * values.length) - 1]
const rows = [],
  decisions = []
function verdict(series) {
  const ratios = series.map((v) => v.ratio)
  if (ratios.includes(null)) return { decision: 'insufficient timer resolution' }
  const ratio = Math.exp(ratios.reduce((sum, v) => sum + Math.log(v), 0) / ratios.length)
  return {
    ratio,
    decision:
      Math.max(...ratios) > 1.05
        ? 'over 5% in at least one browser'
        : ratio > 0.9
          ? 'below 10% aggregate gain'
          : 'within budget',
  }
}
function assess(samples, i, j) {
  let seed = 0x1ac85
  const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32
  assert(samples.length >= 10)
  const pair = samples.map((a) => [a[i], a[j]])
  assert(pair.flat().every((v) => Number.isFinite(v) && v >= 0))
  const quantile = (a, q) =>
    [0, 1].map((index) =>
      p(
        a.map((r) => r[index]),
        q,
      ),
    )
  const p50 = quantile(pair, 0.5),
    p95 = quantile(pair, 0.95)
  const deltas = []
  for (let n = 0; n < 2000; n++) {
    const [before, after] = quantile(
      Array.from(pair, () => pair[Math.floor(next() * pair.length)]),
      0.5,
    )
    deltas.push(after - before)
  }
  return {
    trials: pair.length,
    p50,
    p95,
    ratio: p50.every((v) => v > 0) ? p50[1] / p50[0] : null,
    deltaMs95: [p(deltas, 0.025), p(deltas, 0.975)],
    wins: pair.filter(([a, b]) => b < a).length,
  }
}
for (const path of files) {
  const name =
      (files.some((other) => other !== path && basename(path) === basename(other))
        ? basename(dirname(path)) + '/'
        : '') + basename(path),
    data = JSON.parse(readFileSync(path))
  const groups = new Map()
  function record(engine, operation, comparison, samples, i, j) {
    const row = { name, engine, operation, comparison, ...assess(samples, i, j) }
    rows.push(row)
    const key = operation + ' / ' + comparison
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
  }
  for (const [engine, report] of Object.entries(
    data.engines ?? (data.results?.chromium ? data.results : { chromium: data }),
  )) {
    if (report.stats) {
      assert.deepEqual(data.providers, ['Stock', 'Previous', 'Current', 'Optimized'])
      assert.equal(report.partial.length, 4)
      assert(report.partial.every((r) => r.saved === 47 && r.failed === 1 && r.unchanged))
      for (const { method, samples } of report.stats) {
        record(engine, method, 'original to direct', samples, 0, 2)
        record(engine, method, 'previous to direct', samples, 1, 2)
        record(engine, method, 'direct to batch', samples, 2, 3)
        record(engine, method, 'original to batch', samples, 0, 3)
      }
    } else
      for (const [operation, result] of Object.entries(report.results ?? report)) {
        const samples = result?.samples ?? result?.pairs
        if (Array.isArray(samples)) {
          const comparison = data.control
            ? 'original control'
            : data.reference === 'a8901bd762ec730a7cc9adb0aed187b7bfbe9165'
              ? 'previous to direct'
              : 'original to direct'
          record(engine, operation, comparison, samples, 0, 1)
        }
      }
  }
  assert(groups.size > 0, name + ' has no paired outcomes')
  for (const [operation, series] of groups)
    decisions.push({ name, operation, engines: series.length, ...verdict(series) })
}
const file = 'artifacts/assessment.json'
writeFileSync(file, JSON.stringify({ rows, decisions }, null, 2) + '\n')
console.log(rows.length, 'paired comparisons across', files.length, 'reports saved in', file)
