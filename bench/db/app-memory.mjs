// Exercise the shipped React components and real IndexedDB with each DB build.
// CDP measures the renderer's JS heap, not IndexedDB files or total device RAM.
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { baseline, previousSource } from './baseline.mjs'

const pairs = Number(process.env.PAIRS || 40)
const output = process.env.OUTPUT || 'artifacts/db-app-memory'
const channel = process.env.CHANNEL
const html =
  '<!doctype html><link href="/style.css" rel="stylesheet"><main><div id="app"></div><p id="error"></p></main><script type="module" src="/app.js"></script>'
const css = readFileSync('examples/platform/style.css')
const assets = {}
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
for (const variant of ['previous', 'current']) {
  const result = await build({
    stdin: {
      contents: `import { db } from './examples/platform/kanban.js'
   import './examples/platform/react.jsx'
   window.board = db`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    target: 'es2022',
    format: 'esm',
    minify: true,
    tsconfigRaw: {},
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins:
      variant === 'current'
        ? []
        : [
            {
              name: 'previous',
              setup(b) {
                b.onResolve({ filter: /^@quarkstore\/(db|reactive)$/ }, ({ path }) => ({
                  path,
                  namespace: 'previous',
                }))
                b.onLoad({ filter: /.*/, namespace: 'previous' }, async ({ path }) => ({
                  contents: await previousSource(path.endsWith('reactive')),
                  loader: 'ts',
                }))
              },
            },
          ],
  })
  assets[variant] = result.outputFiles[0].contents
}
assert.notEqual(sha(assets.current), sha(assets.previous))
const browser = await chromium.launch({ channel })
const data = {
  version: browser.version(),
  channel: channel || 'chromium',
  baseline,
  pairs,
  hashes: Object.fromEntries(Object.entries(assets).map(([k, v]) => [k, sha(v)])),
  samples: [],
}
mkdirSync(output, { recursive: true })
const save = () =>
  writeFileSync(output + '/' + data.channel + '.json', JSON.stringify(data, null, 2) + '\n')

async function record(variant) {
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route('http://127.0.0.1/**', (route) => {
      const path = new URL(route.request().url()).pathname
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: html })
      if (path === '/style.css') return route.fulfill({ contentType: 'text/css', body: css })
      if (path === '/app.js')
        return route.fulfill({ contentType: 'text/javascript', body: Buffer.from(assets[variant]) })
      return route.fulfill({ status: 404 })
    })
    await page.goto('http://127.0.0.1/')
    await page.waitForFunction(() => window.board && document.querySelectorAll('article').length === 7)
    const session = await context.newCDPSession(page)
    const heap = async () => {
      await session.send('HeapProfiler.collectGarbage')
      return session.send('Runtime.getHeapUsage')
    }
    const initial = await heap()
    await context.setOffline(true)
    const bulk = await page.evaluate(async () => {
      const store = window.board.tasks
      const times = []
      for (let k = 0; k < 5; k++) {
        const docs = Array.from({ length: 1000 }, (_, i) => ({
          id: 'page:' + k + ':' + i,
          status: 'Open',
          updated: 1000 * k + i,
          title: 'Task ' + i + ' ' + '.'.repeat(256),
        }))
        const start = performance.now()
        await store.bulkPut(docs)
        times.push(performance.now() - start)
      }
      if ((await store.count()) !== 5009) throw Error('Wrong seed count')
      return times
    })
    const afterLoad = await heap()
    const timings = await page.evaluate(async () => {
      const events = { create: [], move: [], query: [] }
      const cols = document.querySelectorAll('section')
      const input = document.querySelector('input[name=title]')
      const change = (action, ready) =>
        new Promise((resolve, reject) => {
          const observer = new MutationObserver(() => {
            if (ready()) {
              const elapsed = performance.now() - start
              observer.disconnect()
              clearTimeout(timer)
              resolve(elapsed)
            }
          })
          const timer = setTimeout(() => {
            observer.disconnect()
            reject(Error('UI did not publish the committed change'))
          }, 10000)
          observer.observe(document.querySelector('#app'), {
            childList: true,
            subtree: true,
            attributes: true,
          })
          const start = performance.now()
          action()
        })
      const find = (col, text) =>
        [...cols[col].querySelectorAll('article')].find((a) => a.querySelector('input').value === text)
      for (let n = 0; n < 12; n++) {
        const title = 'Offline task ' + n
        input.value = title
        const create = await change(
          () => input.form.requestSubmit(),
          () => find(0, title),
        )
        const button = find(0, title).querySelector('button')
        const move = await change(
          () => button.click(),
          () => !find(0, title) && find(1, title),
        )
        const start = performance.now()
        const page = await window.board.tasks
          .where({ status: 'Doing' })
          .orderBy('updated', 'desc')
          .limit(50)
          .toArray()
        const query = performance.now() - start
        if (!page.some((row) => row.title === title)) throw Error('UI/storage mismatch')
        if (n >= 2) {
          events.create.push(create)
          events.move.push(move)
          events.query.push(query)
        }
      }
      return events
    })
    const beforeCollection = await session.send('Runtime.getHeapUsage')
    const afterEdits = await heap()
    const rows = await page.evaluate(() => window.board.tasks.count())
    assert.equal(rows, 5021)
    assert.equal(await page.locator('#error').textContent(), '')
    assert.deepEqual(errors, [])
    return { initial, afterLoad, beforeCollection, afterEdits, bulk, timings, rows }
  } finally {
    await context.close()
  }
}
try {
  for (let i = -2; i < pairs; i++) {
    const pair = {}
    for (const name of i % 2 ? ['previous', 'current'] : ['current', 'previous'])
      pair[name] = await record(name)
    if (i >= 0) {
      data.samples.push(pair)
      save()
      if (i % 5 === 0) console.log(i + 1, '/', pairs)
    }
  }
} finally {
  await browser.close()
}
console.log(pairs, 'offline React pairs passed on', data.channel)
