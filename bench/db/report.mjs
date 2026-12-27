import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { validCommitProfile } from './check-commits.mjs'
const dir = (process.env.OUTPUT || 'bench/db/results') + '/'
const quantile = (list, p) => [...list].sort((a, b) => a - b)[Math.ceil(list.length * p) - 1]
const geo = (xs) => Math.exp(xs.reduce((sum, x) => sum + Math.log(x), 0) / xs.length)
let seed = 17
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
const rows = []
for (const file of readdirSync(dir).filter((f) => /^[a-z]+-\d+(-worker)?\.json$/.test(f))) {
  const {
    name,
    version,
    pairs,
    volumes,
    extras,
    baseline: revision,
    liveBaseline,
    commitCosts,
    related,
    versions,
    tanstack,
  } = JSON.parse(readFileSync(dir + file))
  if (commitCosts && !volumes.every((v) => validCommitProfile(v, pairs)))
    throw Error('Incomplete commit profile in ' + file)
  const add = (section, size, data, candidate, baseline) => {
    for (const [operation, samples] of Object.entries(data)) {
      const a = samples[candidate],
        b = samples[baseline]
      if ((related || tanstack) && !b) continue
      // A group of four can finish in one clock tick. Resample matched
      // passes and compare totals for this workload, retaining zero ticks.
      const ratioOfMeans = a.reduce((s, t) => s + t, 0) / b.reduce((s, t) => s + t, 0)
      const ratios = commitCosts ? [] : a.map((t, i) => t / b[i])
      const bootstrap = Array.from({ length: 1000 }, () => {
        if (!commitCosts) return geo(ratios.map(() => ratios[Math.floor(random() * a.length)]))
        let sumA = 0,
          sumB = 0
        for (let j = 0; j < a.length; j++) {
          const i = Math.floor(random() * a.length)
          sumA += a[i]
          sumB += b[i]
        }
        return sumB ? sumA / sumB : Infinity
      })
      rows.push({
        file,
        context: file.includes('-worker') ? 'worker' : 'page',
        name,
        version,
        pairs: a.length,
        // The generic timer clamps a zero tick to 0.001 ms. Flag fragile ratios
        // and retain a comparison of the totals for a sensitivity check.
        timerFloorPairs: a.filter((t, i) => t <= 0.001 || b[i] <= 0.001).length,
        ratioOfMeans,
        estimator: commitCosts ? 'ratioOfMeans' : undefined,
        section,
        size,
        operation,
        candidate,
        baseline,
        p50: quantile(a, 0.5),
        p95: quantile(a, 0.95),
        base: quantile(b, 0.5),
        wins: a.filter((x, i) => x < b[i]).length,
        ratio: commitCosts ? ratioOfMeans : geo(ratios),
        low: quantile(bootstrap, 0.025),
        high: quantile(bootstrap, 0.975),
      })
    }
  }
  for (const { size, samples, memory } of volumes)
    for (const ref of tanstack
      ? ['official', 'indexed', 'dexie']
      : related
        ? ['dexie', 'dexieRow', 'dexieEach', 'dexieCards', 'immutable']
        : commitCosts
          ? ['native', 'tracked', 'previous']
          : liveBaseline
            ? ['previous']
            : revision
              ? ['dexie', 'previous']
              : ['dexie', 'native', 'adapter']) {
      add('DB', size, samples, 'quark', ref)
      if (memory) add('Heap bytes', size, memory, 'quark', ref)
    }
  if (extras) {
    add('KV', 1, extras.kvSamples, 'compatibleKV', 'idb-keyval')
    add('KV', 1, extras.kvSamples, 'compatibleLF', 'localForage')
    add('DB', 50, extras.durable, 'quark', 'tanstack')
  }
  const ratios = rows
    .filter(
      (r) =>
        r.file === file &&
        r.baseline ===
          (tanstack ? 'official' : liveBaseline || commitCosts || versions ? 'previous' : 'dexie'),
    )
    .map((r) => r.ratio)
  console.log(
    name,
    pairs,
    volumes.map((v) => v.size),
    geo(ratios).toFixed(3),
  )
}
writeFileSync(
  process.env.OUTPUT ? dir + 'summary.json' : 'bench/db/summary.json',
  JSON.stringify(rows, (_, v) => (typeof v === 'number' ? Number(v.toFixed(5)) : v)),
)
