// Compare the same built React board with and without its early storage entry.
// Use a fresh browser context for each load. Neither arm gets an artificial delay.
import { chromium, firefox, webkit } from 'playwright'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { strict as assert } from 'node:assert'
const root = 'site/public/studio/'
const out = process.env.OUTPUT || 'artifacts/board-startup'
const pairs = Number(process.env.PAIRS || 12)
const files = new Map()
const html = readFileSync(root + 'react.html', 'utf8')
const early = html.match(
  /(?:<link rel=modulepreload href="[\w-]+\.js">)*<script type=module data-storage src="[\w-]+\.js"><\/script>/,
)?.[0]
assert(early)
mkdirSync(out, { recursive: true })
const server = createServer((req, res) => {
  const path = req.url.slice(1)
  res.setHeader('Cache-Control', 'no-store')
  if (path === 'start' || path === 'view') {
    res.setHeader('Content-Type', 'text/html')
    res.end(path === 'start' ? html : html.replace(early, ''))
  } else if (/^[\w-]+\.(js|css)$/.test(path)) {
    if (!files.has(path)) files.set(path, readFileSync(root + path))
    res.setHeader('Content-Type', path.endsWith('.js') ? 'text/javascript' : 'text/css')
    res.end(files.get(path))
  } else res.writeHead(404).end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
async function measure(browser, variant) {
  const ctx = await browser.newContext()
  try {
    const page = await ctx.newPage()
    const scripts = []
    page.on('request', (req) => {
      const path = new URL(req.url()).pathname
      if (path.endsWith('.js')) scripts.push(path)
    })
    await page.addInitScript(() => {
      const data = (window.startup = {})
      const open = IDBFactory.prototype.open
      IDBFactory.prototype.open = function (...args) {
        if (args[0] !== 'quark-demo-kanban') return open.apply(this, args)
        data.started = performance.now()
        const req = open.apply(this, args)
        req.addEventListener('upgradeneeded', () => {
          data.fresh = true
        })
        req.addEventListener('success', () => {
          data.opened = performance.now()
        })
        return req
      }
      const obs = new MutationObserver(() => {
        if (document.querySelectorAll('#app article').length === 7) {
          data.ready = performance.now()
          obs.disconnect()
        }
      })
      obs.observe(document, { childList: true, subtree: true })
    })
    await page.goto('http://127.0.0.1:' + server.address().port + '/' + variant)
    await page.waitForFunction(() => window.startup.ready)
    const v = await page.evaluate(() => window.startup)
    assert(v.fresh && v.ready >= v.opened && v.opened >= v.started)
    return { ...v, scripts: scripts.sort() }
  } finally {
    await ctx.close()
  }
}
try {
  for (const [engine, driver] of Object.entries({
    chromium,
    firefox,
    webkit,
    chrome: chromium,
    msedge: chromium,
  })) {
    if (process.argv.length > 2 && !process.argv.slice(2).includes(engine)) continue
    const browser = await driver.launch({
      channel: ['chrome', 'msedge'].includes(engine) ? engine : undefined,
    })
    try {
      const samples = []
      for (let pass = -2; pass < pairs; pass++) {
        const row = {}
        for (const v of pass % 2 ? ['start', 'view'] : ['view', 'start'])
          row[v] = await measure(browser, v)
        // Faster loading cannot be attributed to skipping part of the application.
        assert.deepEqual(row.start.scripts, row.view.scripts)
        assert.equal(new Set(row.start.scripts).size, row.start.scripts.length)
        if (pass >= 0) samples.push(row)
      }
      const hashes = Object.fromEntries(
        [...files, ['react.html', html]].map(([f, b]) => [
          f,
          createHash('sha256').update(b).digest('hex'),
        ]),
      )
      writeFileSync(
        out + '/' + engine + '.json',
        JSON.stringify({ engine, version: browser.version(), pairs, hashes, samples }, null, 2),
      )
      const stat = (v, key) => {
        const times = samples.map((x) => x[v][key]).sort((a, b) => a - b)
        return ((times[Math.floor((pairs - 1) / 2)] + times[Math.floor(pairs / 2)]) / 2).toFixed(2)
      }
      console.log(
        engine,
        pairs,
        'early vs view, open issued',
        stat('start', 'started'),
        stat('view', 'started'),
        'board ready',
        stat('start', 'ready'),
        stat('view', 'ready'),
      )
    } finally {
      await browser.close()
    }
  }
} finally {
  server.close()
}
