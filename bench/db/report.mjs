import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
const dir = 'bench/db/results/'
const quantile = (list, p) => [...list].sort((a, b) => a - b)[Math.ceil(list.length * p) - 1]
const geo = (xs) => Math.exp(xs.reduce((sum, x) => sum + Math.log(x), 0) / xs.length)
let seed = 17
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
const rows = []
for (const file of readdirSync(dir).filter((f) => /^[a-z]+-\d+(-worker)?\.json$/.test(f))) {
  const { name, version, pairs, volumes, extras } = JSON.parse(readFileSync(dir + file))
  const add = (section, size, data, candidate, baseline) => {
    for (const [operation, samples] of Object.entries(data)) {
      const a = samples[candidate],
        b = samples[baseline]
      const ratios = a.map((t, i) => t / b[i])
      const bootstrap = Array.from({ length: 1000 }, () =>
        geo(ratios.map(() => ratios[Math.floor(random() * a.length)])),
      )
      rows.push({
        file,
        context: file.includes('-worker') ? 'worker' : 'page',
        name,
        version,
        pairs: a.length,
        section,
        size,
        operation,
        candidate,
        baseline,
        p50: quantile(a, 0.5),
        p95: quantile(a, 0.95),
        base: quantile(b, 0.5),
        wins: ratios.filter((x) => x < 1).length,
        ratio: geo(ratios),
        low: quantile(bootstrap, 0.025),
        high: quantile(bootstrap, 0.975),
      })
    }
  }
  for (const { size, samples } of volumes)
    for (const ref of ['dexie', 'native', 'adapter']) add('DB', size, samples, 'quark', ref)
  if (extras) {
    add('KV', 1, extras.kvSamples, 'compatibleKV', 'idb-keyval')
    add('KV', 1, extras.kvSamples, 'compatibleLF', 'localForage')
    add('DB', 50, extras.durable, 'quark', 'tanstack')
  }
  const ratios = rows.filter((r) => r.file === file && r.baseline === 'dexie').map((r) => r.ratio)
  console.log(
    name,
    pairs,
    volumes.map((v) => v.size),
    geo(ratios).toFixed(3),
  )
}
writeFileSync(
  'bench/db/summary.json',
  JSON.stringify(rows, (_, v) => (typeof v === 'number' ? Number(v.toFixed(5)) : v)),
)
