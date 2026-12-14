import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'

// Reusing one database for every trial can make later writes much slower.
// Rotate the two variants and give each the same sequence on a new origin.
export async function fresh(browser, engine, variants, baselines) {
  const quick = process.argv.includes('--quick')
  const standalone = process.argv.includes('--independent')
  const repeat = process.argv.includes('--repeat')
  const config = quick ? { n: 80, rounds: 2, warmup: 1 } : { n: 1000, rounds: 15, warmup: 2 }
  const rows = []
  const ids = ['rc3', 'candidate']
  for (let round = -config.warmup; round < config.rounds; round++) {
    for (let j = 0; j < 2; j++) {
      const index = (round + j + Number(repeat)) & 1
      const context = await browser.newContext()
      try {
        const page = await context.newPage()
        await page.route('http://localhost/**', (r) =>
          r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Fresh database</title>' }),
        )
        await page.goto('http://localhost/')
        await page.addScriptTag({ content: variants[index + 1] })
        const result = await page.evaluate(
          async ({ n, standalone }) => {
            const api = globalThis.Current ?? globalThis.Previous
            const name = crypto.randomUUID()
            const db = api.createStore({ name }),
              group = api.createStore({ name, batching: 'atomic' })
            const key = (prefix, i) => prefix + String(i).padStart(6, '0')
            const items = (fn) =>
              Array.from({ length: n }, (_, i) => [fn(i), String(i).padEnd(512, 'x')])
            const even = items((i) => key('doc-', i * 2))
            const odd = items((i) => key('doc-', i * 2 + 1) + '-item')
            const expected = new Map()
            const times = {}
            async function write(scenario, records, store) {
              const start = performance.now()
              if (store) await Promise.all(records.map(([k, v]) => store.set(k, v)))
              else await db.setMany(records)
              times[scenario] = performance.now() - start
              for (const [k, v] of records) expected.set(k, v)
            }
            async function read(scenario, records) {
              const keys = records.map((p) => p[0]),
                start = performance.now()
              const result = await db.getMany(keys)
              times[scenario] = performance.now() - start
              if (
                result.length !== keys.length ||
                records.some(([k], i) => result[i] !== expected.get(k))
              )
                throw Error(scenario + ' wrong result')
            }
            try {
              await db.count()
              await group.count()
              if (!standalone) {
                await write('setMany', even)
                await write('setAuto', odd, group)
                await read('getSparse', even)
                await read('getOpaqueFirst', odd)
                await read('getOpaqueWarm', odd)
                await write(
                  'setManyRepeated',
                  items((i) => key('a', i % (n / 10))),
                )
                await write(
                  'setAutoRepeated',
                  items((i) => key('b', i % (n / 10))),
                  group,
                )
              }
              await write(
                'setIndependent',
                items((i) => key('c', i)),
                db,
              )
              const stored = await db.entries()
              if (stored.length !== expected.size || stored.some(([k, v]) => expected.get(k) !== v))
                throw Error('Bad final state')
              return times
            } finally {
              db.close()
              group.close()
            }
          },
          { ...config, standalone },
        )
        if (round >= 0) rows.push({ round, variant: ids[index], ...result })
      } finally {
        await context.close()
      }
    }
    console.log(engine, 'fresh round', round + 1)
  }
  const data = {
    engine,
    version: browser.version(),
    platform: process.platform,
    cpu: os.cpus()[0].model,
    date: new Date().toISOString(),
    config,
    baseline: baselines.rc3,
    packageVersion: JSON.parse(readFileSync('packages/quarkstore/package.json')).version,
    hash: variants.slice(1).map((s) => createHash('sha256').update(s).digest('hex')),
    rows,
  }
  const dest = quick ? 'lab/dist' : 'lab/results'
  mkdirSync(dest, { recursive: true })
  writeFileSync(
    dest + (standalone ? '/independent-' : repeat ? '/repeat-' : '/fresh-') + engine + '.json',
    JSON.stringify(data, null, 2) + '\n',
  )
  for (const name of Object.keys(rows[0]).slice(2)) {
    const median = (arr) => arr.toSorted((a, b) => a - b)[Math.floor(arr.length / 2)]
    const values = ids.map((id) => rows.filter((row) => row.variant === id).map((row) => row[name]))
    console.log(
      engine,
      name,
      ...values.map((arr) => median(arr).toFixed(2)),
      'paired ratio',
      median(values[0].map((v, i) => v / values[1][i])).toFixed(3),
    )
  }
}
