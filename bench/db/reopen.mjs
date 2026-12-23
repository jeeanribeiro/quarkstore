import { build } from 'esbuild'
import { chromium, firefox, webkit } from 'playwright'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { baseline, previousSource } from './baseline.mjs'

// Reopen one existing physical database in all three clients. This controls
// for schema and data layout. Use first-open.mjs for fresh-origin startup.
const out = process.env.OUTPUT || 'artifacts/db-reopen'
mkdirSync(out, { recursive: true })
const code = (
  await build({
    stdin: {
      contents: `import * as current from '@quarkstore/db'
    import * as previous from 'saved'
    export {current,previous}`,
      resolveDir: process.cwd(),
    },
    plugins: [
      {
        name: 'snapshot',
        setup(b) {
          b.onResolve({ filter: /^saved$/ }, () => ({ path: 'previous.ts', namespace: 'snapshot' }))
          b.onLoad({ filter: /.*/, namespace: 'snapshot' }, async () => ({
            contents: await previousSource(),
            loader: 'ts',
          }))
        },
      },
    ],
    bundle: true,
    format: 'iife',
    globalName: 'Reopen',
    write: false,
    minify: true,
    target: 'es2022',
    tsconfigRaw: {},
  })
).outputFiles[0].text
const hash = createHash('sha256').update(code).digest('hex')
for (const [name, engine] of Object.entries({
  chromium,
  firefox,
  webkit,
  chrome: chromium,
  msedge: chromium,
})) {
  const browser = await engine.launch({
    channel: ['chrome', 'msedge'].includes(name) ? name : undefined,
  })
  try {
    const page = await browser.newPage()
    await page.route('http://localhost/**', (r) =>
      r.fulfill({
        body: '<!doctype html>',
        contentType: 'text/html',
        headers: {
          'Cross-Origin-Opener-Policy': 'same-origin',
          'Cross-Origin-Embedder-Policy': 'require-corp',
        },
      }),
    )
    await page.goto('http://localhost/')
    await page.addScriptTag({ content: code })
    const results = await page.evaluate(async () => {
      const runs = []
      for (const tables of [1, 8]) {
        const name = 'reopen-' + tables
        const make = (api) =>
          api.database(name, {
            version: 1,
            tables: Object.fromEntries(
              Array.from({ length: tables }, (_, i) => [
                'items' + i,
                api.table().primaryKey('id').index('status').index(['status', 'n']),
              ]),
            ),
          })
        const db = make(Reopen.current),
          before = make(Reopen.previous)
        await db.items0.put({ id: 'saved', status: 'open', n: 1 })
        db.close()
        const native = {
          open: () =>
            new Promise((resolve, reject) => {
              const r = indexedDB.open(name, 1)
              r.onsuccess = () => resolve(r.result)
              r.onerror = () => reject(r.error)
            }),
        }
        const clients = { current: db, previous: before, native }
        const labels = Object.keys(clients)
        const samples = { current: [], previous: [], native: [] }
        for (let round = 0; round < 114; round++) {
          const i = round % 3,
            order = labels.slice(i).concat(labels.slice(0, i))
          if (round % 6 >= 3) order.reverse()
          for (const label of order) {
            const client = clients[label]
            const t = performance.now()
            const handle = await client.open()
            const elapsed = performance.now() - t
            if (handle.objectStoreNames.length !== tables + 1) throw Error('Mismatched store count')
            if (round >= 12) samples[label].push(elapsed)
            if (label === 'native') handle.close()
            else client.close()
            await Promise.resolve()
          }
        }
        if ((await db.items0.get('saved'))?.n !== 1) throw Error('Missing data after reopen')
        db.close()
        runs.push({ tables, samples })
      }
      return runs
    })
    writeFileSync(
      out + '/' + name + '.json',
      JSON.stringify({ name, version: browser.version(), hash, baseline, results }, null, 2) + '\n',
    )
    for (const { tables, samples } of results) {
      const mean = (key) => samples[key].reduce((a, b) => a + b, 0) / samples[key].length
      console.log(
        name,
        tables,
        'tables, ms',
        Object.keys(samples)
          .map((k) => k + ' ' + mean(k).toFixed(3))
          .join(', '),
      )
    }
  } finally {
    await browser.close()
  }
}
