import { build } from 'esbuild'
import { chromium, firefox, webkit } from 'playwright'
import { writeFileSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { baseline, previousSource } from './baseline.mjs'
const isolated = process.env.ISOLATED === '1'
const reads = process.env.SHARED_READS === '1'
const reactive = process.env.REACTIVE === '1'
const updatesOnly = process.env.ATOMIC === 'updates'
const atomic = updatesOnly || process.env.ATOMIC === '1'
const costs = process.env.COMMIT_COSTS === '1'
const related = process.env.RELATED === '1'
if (costs && (atomic || reactive)) throw Error('Choose just one workload')
const paired = atomic || reactive || costs
if ((reads && paired) || (related && (reads || paired))) throw Error('Choose just one workload')
const pairs = Number(process.env.PAIRS || (paired ? 100 : 40))
const sizes = (
  process.env.SIZES || (costs ? '5' : paired || related ? '1000' : '100,1000,10000,100000,1000000')
)
  .split(',')
  .map(Number)
const bundle = (
  await build({
    entryPoints: [
      related
        ? 'bench/db/related.js'
        : costs
          ? 'bench/db/commits.js'
          : reads
            ? 'bench/db/reads.js'
            : reactive
              ? 'bench/db/reactive.js'
              : atomic
                ? 'bench/db/atomic.js'
                : 'bench/db/workload.js',
    ],
    plugins: paired
      ? [
          {
            name: 'before',
            setup(build) {
              build.onResolve({ filter: /^quarkstore-before(-live)?$/ }, ({ path }) => ({
                path,
                namespace: 'before',
              }))
              build.onLoad({ filter: /.*/, namespace: 'before' }, async ({ path }) => ({
                contents: await previousSource(path.endsWith('-live')),
                loader: 'ts',
              }))
            },
          },
        ]
      : [],
    bundle: true,
    minify: true,
    format: 'iife',
    globalName: 'Workload',
    define: {
      'process.env.NODE_ENV': '"production"',
      'process.env.UPDATES_ONLY': JSON.stringify(updatesOnly),
    },
    target: 'es2022',
    write: false,
    tsconfigRaw: {},
  })
).outputFiles[0].text
const hash = createHash('sha256').update(bundle).digest('hex')
const folder =
  process.env.OUTPUT ||
  (related
    ? 'artifacts/db-related'
    : costs
      ? 'artifacts/db-commit-costs'
      : reads
        ? 'artifacts/db-shared-reads'
        : reactive
          ? 'artifacts/db-reactive'
          : atomic
            ? 'artifacts/db-atomic'
            : 'bench/db/results')
const worker = process.env.WORKER === undefined ? atomic : process.env.WORKER === '1'
mkdirSync(folder, { recursive: true })
const names = { chromium, firefox, webkit, chrome: chromium, msedge: chromium }
for (const name of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(names)) {
  const browser = await names[name].launchPersistentContext('', {
    channel: ['chrome', 'msedge'].includes(name) ? name : undefined,
  })
  try {
    const report = {
      name,
      version: browser.browser().version(),
      hash,
      pairs,
      worker,
      isolated,
      baseline: paired ? baseline : undefined,
      commitCosts: costs || undefined,
      related: related || undefined,
      liveBaseline: reactive
        ? createHash('sha256')
            .update(await previousSource(true))
            .digest('hex')
        : undefined,
      volumes: [],
    }
    const save = () =>
      writeFileSync(
        folder + '/' + name + '-' + pairs + (worker ? '-worker' : '') + '.json',
        JSON.stringify(report),
      )
    for (const size of sizes) {
      const page = await browser.newPage()
      await page.route('http://127.0.0.1/**', (route) =>
        route.fulfill({
          body: '<!doctype html>',
          contentType: 'text/html',
          headers: isolated
            ? {
                'Cross-Origin-Opener-Policy': 'same-origin',
                'Cross-Origin-Embedder-Policy': 'require-corp',
              }
            : undefined,
        }),
      )
      await page.goto('http://127.0.0.1/')
      if (isolated && !(await page.evaluate(() => crossOriginIsolated)))
        throw Error('Isolation unavailable')
      await page.addScriptTag({ content: bundle })
      console.log(name, size, pairs, new Date().toISOString())
      const result = worker
        ? await page.evaluate(
            ([source, size, pairs]) =>
              new Promise((resolve, reject) => {
                const code =
                  source +
                  ';self.onmessage=async({data})=>{try{postMessage({value:await Workload.bench(...data)})}catch(e){postMessage({error:String(e)})}}'
                const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
                const thread = new Worker(url)
                thread.onerror = (e) => reject(Error(e.message))
                thread.onmessage = ({ data }) => {
                  thread.terminate()
                  URL.revokeObjectURL(url)
                  if (data.error) reject(Error(data.error))
                  else resolve(data.value)
                }
                thread.postMessage([size, pairs])
              }),
            [bundle, size, pairs],
          )
        : await page.evaluate(([size, pairs]) => Workload.bench(size, pairs), [size, pairs])
      report.volumes.push(result)
      save()
      if (!paired && !reads && !related && size === sizes[0] && !process.env.SKIP_EXTRAS) {
        report.extras = await page.evaluate((pairs) => Workload.extras(pairs), pairs)
        save()
      }
      await page.close()
    }
  } catch (error) {
    console.error(name, error)
    process.exitCode = 1
  } finally {
    await browser.close()
  }
}
