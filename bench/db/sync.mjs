import { chromium } from 'playwright'
import { build } from 'esbuild'
import { createServer } from 'node:http'
import { createSyncServer, demoCredentials } from '@quarkstore/sync/server'
import { createHash } from 'node:crypto'
import { writeFileSync, mkdirSync, mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const folder = mkdtempSync(join(tmpdir(), 'quark-timing-'))
const auth = demoCredentials()
const service = createSyncServer({
  file: join(folder, 'timings.sqlite'),
  authorize: auth.authorize,
  requestsPerMinute: 20000,
})
const code = (
  await build({
    stdin: {
      contents:
        'export {database,table} from "@quarkstore/db";export {createSync} from "@quarkstore/sync"',
      resolveDir: process.cwd(),
    },
    bundle: true,
    tsconfigRaw: {},
    format: 'iife',
    globalName: 'Platform',
    write: false,
    minify: true,
  })
).outputFiles[0].text
const server = createServer((req, res) => {
  if (req.url === '/') {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end('<!doctype html>')
  } else service.handle(req, res)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  await page.goto('http://127.0.0.1:' + server.address().port)
  await page.addScriptTag({ content: code })
  const samples = await page.evaluate(async (token) => {
    const { database, table, createSync } = Platform
    const create = (name) => {
      const db = database(name, { version: 1, tables: { items: table().primaryKey('id') } })
      const sync = createSync(db, {
        endpoint: location.origin,
        token: () => token,
        tables: ['items'],
        workspace: 'demo',
        automatic: false,
      })
      return { db, sync }
    }
    const a = create('a'),
      b = create('b')
    await a.sync.start()
    await b.sync.start()
    const samples = { backlog50: [], conflict: [], attachment64KiB: [] }
    async function measure(i, key, fn) {
      const start = performance.now()
      await fn()
      if (i >= 0) samples[key].push(performance.now() - start)
    }
    for (let i = -2; i < 40; i++) {
      await a.db.items.bulkPut(Array.from({ length: 50 }, (_, id) => ({ id, title: String(i) })))
      await measure(i, 'backlog50', async () => {
        await a.sync.flush()
        await b.sync.flush()
      })
      if ((await b.db.items.get(1)).title !== String(i)) throw Error('Backlog mismatch')
      await a.db.items.put({ id: 0, title: 'a' })
      await b.db.items.put({ id: 0, title: 'b' })
      await measure(i, 'conflict', async () => {
        await a.sync.flush()
        await b.sync.flush()
        const [conflict] = await b.sync.conflicts()
        if (!conflict) throw Error('Missing conflict')
        await b.sync.resolve(conflict, 'remote')
      })
      const bytes = new Uint8Array(65536).fill(i + 2)
      await measure(i, 'attachment64KiB', async () => {
        const ref = await a.sync.upload(bytes)
        if ((await b.sync.download(ref))[0] !== i + 2) throw Error('Attachment mismatch')
      })
    }
    a.sync.dispose()
    b.sync.dispose()
    a.db.close()
    b.db.close()
    return samples
  }, auth.token)
  const quantiles = Object.fromEntries(
    Object.entries(samples).map(([name, times]) => {
      const sorted = [...times].sort((a, b) => a - b)
      return [name, { p50: sorted[19], p95: sorted[37] }]
    }),
  )
  const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
  const out = process.env.OUTPUT || 'bench/db/results'
  mkdirSync(out, { recursive: true })
  writeFileSync(
    join(out, 'sync.json'),
    JSON.stringify(
      {
        version: browser.version(),
        client: digest(code),
        server: digest(readFileSync('packages/sync/dist/server.js')),
        quantiles,
        samples,
      },
      null,
      2,
    ),
  )
  console.log(quantiles)
} finally {
  await browser.close()
  server.close()
  await service.close()
  rmSync(folder, { recursive: true, force: true })
}
