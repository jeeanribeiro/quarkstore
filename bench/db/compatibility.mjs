// Integration test against the original preview. Use the checked-in schema
// fixture in tests/web/db-contract.spec.ts when running from a shallow clone.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium, firefox, webkit } from 'playwright'

const revision = '0425ba62ca82159b7276b3120034ee32d2f13ae3'
const original = execFileSync('git', ['show', revision + ':packages/db/src/index.ts'], {
  encoding: 'utf8',
})
const preview = (
  await build({
    stdin: { contents: original, loader: 'ts' },
    target: 'es2020',
    platform: 'neutral',
    format: 'esm',
    tsconfigRaw: {},
    write: false,
  })
).outputFiles[0].text
const current = readFileSync(process.env.DB_MODULE || 'packages/db/dist/index.js', 'utf8')
const hash = (s) => createHash('sha256').update(s).digest('hex')
const report = { revision, preview: hash(preview), current: hash(current), results: [] }
for (const [name, driver] of Object.entries({
  chromium,
  firefox,
  webkit,
  chrome: chromium,
  msedge: chromium,
})) {
  if (process.argv.length > 2 && !process.argv.slice(2).includes(name)) continue
  const browser = await driver.launch({
    channel: ['chrome', 'msedge'].includes(name) ? name : undefined,
  })
  try {
    const p = await browser.newPage()
    await p.route('http://127.0.0.1/**', (r) =>
      r.fulfill({ body: '<!doctype html>', contentType: 'text/html' }),
    )
    await p.goto('http://127.0.0.1/')
    const records = await p.evaluate(
      async (sources) => {
        const modules = await Promise.all(
          sources.map(
            (source) => import(URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))),
          ),
        )
        const results = []
        for (const first of [0, 1]) {
          const names = ['publisher', 'slowPairs', 'releasePublisher']
          const id = crypto.randomUUID()
          const connect = (index) => {
            const lib = modules[index]
            return lib.database(id, {
              version: 1,
              tables: Object.fromEntries(names.map((n) => [n, lib.table().primaryKey('id')])),
            })
          }
          const writer = connect(first)
          for (const n of names) await writer[n].put({ id: 1, title: n })
          writer.close()
          const peer = connect(1 - first)
          const events = []
          const data = await Promise.all(names.map(async (n) => (await peer[n].get(1)).title))
          await peer.publisher.update(1, (r) => r)
          const off = peer.observe((e) => events.push([e.revision, e.changes.length]))
          try {
            await peer.slowPairs.bulkPut([{ id: 2 }, { id: 3 }])
            await peer.slowPairs.bulkDelete([2, 3])
            let error
            try {
              await peer.transaction(names, (t) => {
                t.publisher.put({ id: 4 })
                t.slowPairs.add({ id: 1 })
              })
            } catch (e) {
              error = e.name
            }
            await Promise.all(
              Array.from({ length: 32 }, (_, i) =>
                (i % 2 ? writer : peer).releasePublisher.update(1, (r) => ({
                  ...r,
                  n: (r.n ?? 0) + 1,
                })),
              ),
            )
            results.push({
              first,
              exports: Object.keys(modules[first]),
              data,
              events: events.slice(0, 2),
              error,
              rolledBack: !(await writer.publisher.has(4)),
              revision: await writer.metadata('revision'),
              count: (await writer.releasePublisher.get(1)).n,
              remaining: await writer.slowPairs.count(),
            })
          } finally {
            off()
            writer.close()
            peer.close()
            indexedDB.deleteDatabase(id)
          }
        }
        return results
      },
      [preview, current],
    )
    for (const [i, r] of records.entries()) {
      assert.deepEqual(r, {
        first: i,
        exports: ['Database', 'Query', 'Schema', 'Store', 'database', 'table'],
        data: ['publisher', 'slowPairs', 'releasePublisher'],
        events: [
          [5, 1],
          [6, 1],
        ],
        error: 'ConstraintError',
        rolledBack: true,
        revision: 38,
        count: 32,
        remaining: 1,
      })
    }
    report.results.push({ name, version: browser.version(), records })
    console.log(name, 'both creation orders passed')
  } finally {
    await browser.close()
  }
}
if (process.env.CONTRACT_OUTPUT)
  writeFileSync(process.env.CONTRACT_OUTPUT, JSON.stringify(report, null, 2) + '\n')
