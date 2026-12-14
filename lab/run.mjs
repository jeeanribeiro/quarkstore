import { chromium, firefox, webkit } from 'playwright'
import { build } from 'esbuild'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import os from 'node:os'
const quick = process.argv.includes('--quick')
const dir = quick ? 'lab/dist/' : 'lab/results/'
mkdirSync(dir, { recursive: true })
const bundle = await build({
  entryPoints: ['lab/run-browser.js'],
  format: 'iife',
  globalName: 'Lab',
  bundle: true,
  minify: true,
  write: false,
})
const modules = ['lz4', 'zstd', 'msgpack']
const opts = quick
  ? { sizes: [1000, 100000], rounds: 1 }
  : { sizes: [1000, 10000, 100000, 1000000, 10000000], rounds: 5 }
const engines = { chromium, firefox, webkit }
for (const [engine, driver] of Object.entries(engines)) {
  if (process.argv.some((a) => a in engines) && !process.argv.includes(engine)) continue
  const browser = await driver.launch({
    args: engine === 'chromium' ? ['--enable-precise-memory-info'] : [],
  })
  try {
    const page = await browser.newPage()
    page.on('console', (m) => console.log(engine, m.text().slice(0, 140)))
    await page.route('http://localhost/**', (r) => {
      const pathname = new URL(r.request().url()).pathname
      if (modules.some((name) => pathname === '/' + name + '.wasm'))
        return r.fulfill({ contentType: 'application/wasm', path: 'lab/dist' + pathname })
      return r.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><title>QuarkStore codec lab</title>',
      })
    })
    await page.goto('http://localhost/')
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    const meta = {
      date: new Date().toISOString(),
      packageVersion: JSON.parse(readFileSync('packages/quarkstore/package.json')).version,
      engine,
      version: browser.version(),
      platform: process.platform,
      cpu: os.cpus()[0].model,
      rust: execFileSync('rustc', ['-V'], { encoding: 'utf8' }).trim(),
      sizes: JSON.parse(readFileSync('lab/dist/sizes.json')),
      opts,
    }
    const result = await page.evaluate((o) => Lab.run(o), opts)
    writeFileSync(
      dir + 'codecs-' + engine + '.json',
      JSON.stringify({ ...meta, ...result }, null, 2) + '\n',
    )
    console.log(engine, result.rows.length, 'round trips')
  } finally {
    await browser.close()
  }
}
