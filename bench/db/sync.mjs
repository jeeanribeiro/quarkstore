import { chromium } from 'playwright'
import { build } from 'esbuild'
import { createServer } from 'node:http'
import { createSyncServer, demoCredentials } from '@quarkstore/sync/server'
import { createHash } from 'node:crypto'
import { writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bundle, serverSource } from './sync-baseline.mjs'
import { flat } from './source.mjs'
const baseline = process.env.BASELINE_REF
const pairs = Number(process.env.PAIRS || 40)
if (!Number.isInteger(pairs) || pairs < 2 || pairs > 254 || pairs % 2)
  throw Error('Use 2 to 254 pairs, even')
const previousCode = baseline ? await bundle(baseline) : undefined
const previousServer = baseline ? await serverSource(baseline) : undefined
const folder = mkdtempSync(join(tmpdir(), 'quark-timing-'))
const auth = demoCredentials()
const service = createSyncServer({
  file: join(folder, 'timings.sqlite'),
  authorize: auth.authorize,
  requestsPerMinute: 20000,
})

const previous = previousServer
  ? (
      await import('data:text/javascript;base64,' + Buffer.from(previousServer).toString('base64'))
    ).createSyncServer({
      file: join(folder, 'stable.sqlite'),
      authorize: auth.authorize,
      requestsPerMinute: 20000,
    })
  : undefined
const code = baseline
  ? await bundle(undefined, 'Platform')
  : (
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
  } else if (previous && req.url.startsWith('/stable/')) {
    req.url = req.url.slice(7)
    previous.handle(req, res)
  } else service.handle(req, res)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  await page.goto('http://127.0.0.1:' + server.address().port)
  await page.addScriptTag({ content: code })

  if (previousCode) await page.addScriptTag({ content: previousCode })
  const [samples, before] = await page.evaluate(
    async ({ token, pairs, compare }) => {
      async function participant({ database, table, createSync }, prefix) {
        const create = (name) => {
          const db = database(prefix + name, {
            version: 1,
            tables: { items: table().primaryKey('id') },
          })
          const sync = createSync(db, {
            endpoint: location.origin + prefix,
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

        return {
          samples,
          close() {
            a.sync.dispose()
            b.sync.dispose()
            a.db.close()
            b.db.close()
          },
          async run(i) {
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
          },
        }
      }
      const clients = [await participant(Platform, '')]
      if (compare) clients.push(await participant(window.stable, '/stable'))
      for (let i = -2; i < pairs; i++) {
        for (const client of i % 2 ? [...clients].reverse() : clients) await client.run(i)
      }
      for (const client of clients) client.close()
      return clients.map((c) => c.samples)
    },
    { token: auth.token, pairs, compare: !!baseline },
  )
  const summarize = (samples) =>
    Object.fromEntries(
      Object.entries(samples).map(([name, times]) => {
        const sorted = [...times].sort((a, b) => a - b)
        return [name, { p50: sorted[pairs / 2 - 1], p95: sorted[Math.ceil(pairs * 0.95) - 1] }]
      }),
    )
  const quantiles = summarize(samples)
  const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
  const out = process.env.OUTPUT || 'bench/db/results'
  mkdirSync(out, { recursive: true })
  writeFileSync(
    join(out, 'sync.json'),
    JSON.stringify(
      {
        version: browser.version(),
        client: digest(code),
        server: digest(await flat('./packages/sync/dist/server.js')),
        pairs,
        previous: before
          ? {
              ref: baseline,
              client: digest(previousCode),
              server: digest(previousServer),
              quantiles: summarize(before),
              samples: before,
            }
          : undefined,
        quantiles,
        samples,
      },
      null,
      2,
    ),
  )
  if (before) console.log(baseline, summarize(before))
  console.log(quantiles)
} finally {
  await browser.close()
  server.close()
  await previous?.close()
  await service.close()
  rmSync(folder, { recursive: true, force: true })
}
