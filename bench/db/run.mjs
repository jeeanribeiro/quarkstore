import { build } from 'esbuild'
import { chromium, firefox, webkit } from 'playwright'
import { writeFileSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
const pairs = Number(process.env.PAIRS || 40)
const sizes = (process.env.SIZES || '100,1000,10000,100000,1000000').split(',').map(Number)
const bundle = (
  await build({
    entryPoints: ['bench/db/workload.js'],
    bundle: true,
    minify: true,
    format: 'iife',
    globalName: 'Workload',
    define: { 'process.env.NODE_ENV': '"production"' },
    target: 'es2022',
    write: false,
    tsconfigRaw: {},
  })
).outputFiles[0].text
const hash = createHash('sha256').update(bundle).digest('hex')
const folder = process.env.OUTPUT || 'bench/db/results'
const worker = process.env.WORKER === '1'
mkdirSync(folder, { recursive: true })
const names = { chromium, firefox, webkit, chrome: chromium, msedge: chromium }
for (const name of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(names)) {
  const browser = await names[name].launchPersistentContext('', {
    channel: ['chrome', 'msedge'].includes(name) ? name : undefined,
  })
  try {
    const report = { name, version: browser.browser().version(), hash, pairs, worker, volumes: [] }
    const save = () =>
      writeFileSync(
        folder + '/' + name + '-' + pairs + (worker ? '-worker' : '') + '.json',
        JSON.stringify(report),
      )
    for (const size of sizes) {
      const page = await browser.newPage()
      await page.route('http://127.0.0.1/**', (route) =>
        route.fulfill({ body: '<!doctype html>', contentType: 'text/html' }),
      )
      await page.goto('http://127.0.0.1/')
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
      if (size === sizes[0] && !process.env.SKIP_EXTRAS) {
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
