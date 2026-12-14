import { chromium, firefox, webkit } from 'playwright'
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import os from 'node:os'
import { resolve } from 'node:path'
const args = process.argv.slice(2)
const engines = { chromium, firefox, webkit }
const small = args.includes('--quick')
const primary = args.includes('--primary')
if (primary && args.some((arg) => ['--quick', '--append-large', '--refresh-primary'].includes(arg)))
  throw Error('Use --primary alone or with browser names')
const quarkstore = JSON.parse(readFileSync('packages/quarkstore/package.json')).version
const runnerSha256 = createHash('sha256').update(readFileSync('site/public/bench.js')).digest('hex')
const profile = small
  ? [{ count: 100, rounds: 2 }]
  : [
      { count: 1000, rounds: 15, warmup: 2 },
      { count: 1, rounds: 10 },
      { count: 100, rounds: 7 },

      ...[1, 100, 1000].map((count) => ({
        count,
        serial: true,
        select: ['localForage', 'QuarkStore', 'QuarkStore auto'],
        rounds: 3,
      })),
      ...['json', 'binary'].map((kind) => ({ kind, count: 100, rounds: 5 })),
      {
        count: 10000,
        chunk: args.includes('--stress') ? 10000 : 1000,
        rounds: 3,
        select: args.includes('--stress')
          ? undefined
          : [
              'localForage + plugins',
              'idb-keyval',
              'Dexie',
              'IndexedDB',
              'QuarkStore auto',
              'QuarkStore many',
              'QuarkStore compat auto',
            ],
      },
    ]
const versions = JSON.parse(readFileSync('package.json')).devDependencies
const p50 = (list) => list.toSorted((a, b) => a - b)[Math.ceil(list.length / 2) - 1]
for (const [engine, api] of Object.entries(engines)) {
  if (args.some((a) => a in engines) && !args.includes(engine)) continue
  const browser = await api.launch({
    args: engine === 'chromium' ? ['--enable-precise-memory-info'] : [],
  })
  try {
    const page = await browser.newPage()
    page.on('console', (m) => console.log(m.text().slice(0, 180)))
    await page.route('http://localhost/**', (r) =>
      r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Local test</title>' }),
    )
    await page.goto('http://localhost/')
    await page.addScriptTag({ path: resolve('site/public/bench.js') })
    const result = {
      quarkstore,
      runnerSha256,
      engine,
      version: browser.version(),
      platform: os.platform(),
      arch: os.arch(),
      cpu: os.cpus()[0].model,
      date: new Date().toISOString(),
      versions,
      scenarios: [],
    }
    mkdirSync('artifacts/matrix', { recursive: true })
    const filename = 'artifacts/matrix/' + engine + '.json'
    const primaryOnly = args.includes('--refresh-primary')
    if (primaryOnly || args.includes('--append-large')) {
      const previous = JSON.parse(readFileSync(filename))
      for (const key of [
        'engine',
        'version',
        'platform',
        'arch',
        'cpu',
        'quarkstore',
        'runnerSha256',
      ]) {
        if (previous[key] !== result[key]) throw Error('Cannot combine runs with different ' + key)
      }
      result.scenarios = previous.scenarios.filter((s) =>
        primaryOnly ? s.count !== 1000 || s.serial || s.kind !== 'text' : s.count !== 10000,
      )
    }
    const scenarios =
      engine === 'webkit' && args.includes('--compact-webkit')
        ? [
            {
              count: 1000,
              rounds: 3,
              warmup: 1,
              select: [
                'localForage',
                'idb-keyval',
                'QuarkStore',
                'QuarkStore auto',
                'QuarkStore many',
                'QuarkStore compat auto',
              ],
            },
            { count: 1, rounds: 5 },
            { count: 100, rounds: 3 },
            {
              count: 100,
              rounds: 3,
              serial: true,
              select: ['localForage', 'QuarkStore', 'QuarkStore auto'],
            },
            ...['json', 'binary'].map((kind) => ({ kind, count: 10, rounds: 3 })),
          ]
        : profile
    const baseline = { ...profile[0] }
    if (engine === 'webkit' && args.includes('--compact-webkit')) baseline.count = 100
    for (const config of primary ? [baseline] : scenarios) {
      if (primaryOnly && (config.count !== 1000 || config.serial)) continue
      if (args.includes('--append-large') && config.count !== 10000) continue
      if (args.includes('--standard') && config.count === 10000) continue
      console.log('Running', engine, config.count, config.kind || 'text')
      const data = await page.evaluate(
        (o) =>
          QuarkBench.run(o, (p) => {
            if (p.total > 20 && p.current % 3 === 0)
              console.log(p.current + '/' + p.total + ' ' + p.name)
          }),
        config,
      )
      if (primaryOnly) result.scenarios.unshift(data)
      else result.scenarios.push(data)
      const file = small || primary ? (small ? 'quick-' : 'primary-') + engine + '.json' : filename
      writeFileSync(file, JSON.stringify(result, null, 2) + '\n')
      console.log(
        engine,
        data.kind,
        data.count,
        data.serial ? 'serial' : 'concurrent',
        Object.entries(data.samples)
          .map(([k, v]) => k + ' ' + p50(v.write).toFixed(2))
          .join(' | '),
      )
    }
  } finally {
    await browser.close()
  }
}
