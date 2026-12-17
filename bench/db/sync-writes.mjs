// Time the durable local write with sync attached, without HTTP or retries.
import { bundle } from './sync-baseline.mjs'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium, firefox, webkit } from 'playwright'

const output = process.env.OUTPUT || 'artifacts/sync-writes'
const pairs = Number(process.env.PAIRS || 100)
const baseline = process.env.BASELINE_REF || 'v1.0.0'
const engines = { chromium, firefox, webkit, chrome: chromium, msedge: chromium }
const names = process.argv.slice(2)
if (!Number.isInteger(pairs) || pairs < 2 || pairs % 2) throw Error('Use an even number of pairs')
mkdirSync(output, { recursive: true })

const script = (await bundle(baseline)) + (await bundle())
const hash = createHash('sha256').update(script).digest('hex')
for (const name of names.length ? names : ['chromium', 'firefox', 'webkit']) {
  const browser = await engines[name].launch({
    channel: ['chrome', 'msedge'].includes(name) ? name : undefined,
  })
  try {
    const page = await browser.newPage()
    await page.route('http://localhost/', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<script>' + script + '</script>',
        headers: {
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Embedder-Policy': 'require-corp',
        },
      }),
    )
    await page.goto('http://localhost/')
    const samples = await page.evaluate(async (pairs) => {
      const clients = [window.stable, window.candidate].map(
        ({ database, table, createSync }, index) => {
          const db = database('outbox-' + index, {
            version: 1,
            tables: { tasks: table().primaryKey('id').index('status') },
          })
          const sync = createSync(db, {
            tables: ['tasks'],
            workspace: 'demo',
            endpoint: '/unused',
            token: () => 'offline',
            automatic: false,
          })
          return { db, sync }
        },
      )
      const samples = {}
      const row = (id, version) => ({ id, status: 'open', version })
      for (const { db } of clients) await db.tasks.put(row(0, 0))
      for (const metric of ['put', 'update', 'bulk50']) {
        const times = (samples[metric] = [])
        for (let n = -8; n < pairs; n++) {
          const pair = []
          const rows = Array.from({ length: 50 }, (_, id) => row(id, n))
          for (const index of n % 2 ? [1, 0] : [0, 1]) {
            const tasks = clients[index].db.tasks
            const start = performance.now()
            if (metric === 'put') await tasks.put(rows[0])
            if (metric === 'update') await tasks.update(0, (r) => ({ ...r, version: n }))
            if (metric === 'bulk50') await tasks.bulkPut(rows)
            pair[index] = performance.now() - start
          }
          if (n >= 0) times.push(pair)
        }
        for (const { db, sync } of clients) {
          const { pending, conflicts } = await sync.stats()
          const expected = metric === 'bulk50' ? 50 : 1
          if (pending !== expected || conflicts || (await db.tasks.count()) !== expected)
            throw Error('Local records and outbox disagree')
          for (let id = 0; id < expected; id++) {
            const op = await db.metadata(['pending', 'tasks', id])
            if (op.value.version !== pairs - 1 || (await db.tasks.get(id)).version !== pairs - 1)
              throw Error('Stale queued write')
          }
        }
      }
      for (const { db, sync } of clients) {
        sync.dispose()
        db.close()
      }
      return samples
    }, pairs)
    const summary = {}
    for (const [metric, values] of Object.entries(samples)) {
      summary[metric] = [0, 1].map((i) => {
        const sorted = values.map((row) => row[i]).sort((a, b) => a - b)
        return { p50: sorted[Math.ceil(pairs / 2) - 1], p95: sorted[Math.ceil(pairs * 0.95) - 1] }
      })
    }
    const report = {
      name,
      version: browser.version(),
      hash,
      columns: [baseline, 'candidate'],
      pairs,
      summary,
      samples,
    }
    writeFileSync(output + '/' + name + '.json', JSON.stringify(report, null, 2) + '\n')
    console.log(name, JSON.stringify(summary))
  } finally {
    await browser.close()
  }
}
