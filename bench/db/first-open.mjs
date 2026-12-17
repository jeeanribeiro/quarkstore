import { build } from 'esbuild'
import { chromium, firefox, webkit } from 'playwright'
import { createStartup } from './startup-server.mjs'
import assert from 'node:assert/strict'
import QR from '../advanced/node_modules/qrcode/lib/index.js'

const host = process.argv[2] || '127.0.0.1'
const local = host === '127.0.0.1'
const bytes = (
  await build({
    entryPoints: ['bench/db/first-open.js'],
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    write: false,
    tsconfigRaw: {},
  })
).outputFiles[0].contents
const { url, count, runs, order, hash, folder, close } = await createStartup(host, bytes)
try {
  if (local) {
    for (const engine of [chromium, firefox, webkit]) {
      const browser = await engine.launch()
      try {
        const page = await browser.newPage()
        const errors = []
        page.on('pageerror', (e) => errors.push(String(e)))
        await page.goto(url, { waitUntil: 'commit' })
        const status = page.getByRole('heading', { name: /Report received|Test interrupted/ })
        await status.waitFor({ timeout: 90000 })
        if ((await status.textContent()) !== 'Report received')
          throw Error(await page.locator('pre').textContent())
        const report = Array.from(runs.values()).at(-1)
        assert.equal(report.samples.length, count)
        assert.deepEqual(
          report.samples.map((r) => r.engine),
          order,
        )
        assert.equal(report.hash, hash)
        assert.deepEqual(errors, [])
        console.log(engine.name(), browser.version(), 'passed')
      } finally {
        await browser.close()
      }
    }
    close()
  } else {
    await QR.toFile(folder + '/phone.png', url, { width: 420, margin: 3 })
    console.log(url, folder, hash)
    setTimeout(close, 3600000)
  }
} catch (err) {
  close()
  throw err
}
