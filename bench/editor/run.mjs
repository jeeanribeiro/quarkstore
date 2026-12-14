import { build } from 'esbuild'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { run, args, sha, save, pathFor } from '../advanced/tools.mjs'

const quick = args.includes('--quick')
const rounds = quick ? 2 : 12,
  warmups = quick ? 1 : 2
const profiles = [resolve('bench/editor/node_modules/idb/build/index.js'), pathFor('idb', false)]
const sources = {}
const gzip = [],
  inputs = []
for (const [i, idb] of profiles.entries()) {
  const bundle = await build({
    entryPoints: ['bench/editor/main.jsx'],
    alias: { idb },
    bundle: true,
    write: false,
    metafile: true,
    target: 'es2020',
    format: 'iife',
    define: { 'process.env.NODE_ENV': '"production"' },
    legalComments: 'none',
    minify: true,
  })
  if (!Object.keys(bundle.metafile.inputs).some((p) => resolve(p) === idb))
    throw Error('Unexpected idb resolution')
  const bytes = bundle.outputFiles[0].contents
  sources['/editor' + i + '.js'] = Buffer.from(bytes)
  inputs.push(sha(bytes))
  gzip.push(gzipSync(bytes, { level: 9 }).length)
}
const css = readFileSync('bench/editor/node_modules/tldraw/tldraw.css', 'utf8')
const result = await run('chromium', sources, async (page, version) => {
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const origin = page.url()
  // Keep this isolated local editor offline, including any optional CDN assets.
  await page.route('**/*', (r) => (r.request().url().startsWith(origin) ? r.continue() : r.abort()))
  let revision = 0
  const count = 120
  async function visit(i, checkOnly = false) {
    await page.goto(origin)
    await page.addStyleTag({ content: css })
    await page.addScriptTag({ url: '/editor' + i + '.js' })
    try {
      await page.waitForFunction(() => !!window.editor, null, { timeout: 18000 })
    } catch (e) {
      console.log((await page.locator('body').innerText()).slice(0, 320), errors.slice(0, 3))
      throw e
    }
    const data = await page.evaluate(
      async ({ count, revision, checkOnly }) => {
        const ed = window.editor
        const ids = Array.from({ length: count }, (_, n) => 'shape:row' + n)
        if (!document.querySelector('.tl-canvas')) throw Error('Editor did not mount')
        if (
          revision &&
          (ed.getCurrentPageShapes().length !== count ||
            !ids.every((id, n) => ed.getShape(id)?.x === n * 5 + revision))
        )
          throw Error('Drawing did not survive reload ' + revision)
        if (checkOnly) return
        // Let initial layout and the editor's startup persistence settle before editing.
        await new Promise((resolve) => setTimeout(resolve, 650))
        const put = IDBObjectStore.prototype.put
        let start
        let first
        const complete = new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(Error('Missing committed drawing')), 20000)
          IDBObjectStore.prototype.put = function (value, ...keys) {
            const req = put.call(this, value, ...keys)
            if (this.name === 'records' && value?.id === ids[0] && value.x === revision + 1) {
              first = performance.now()
              this.transaction.addEventListener(
                'complete',
                () => {
                  clearTimeout(timer)
                  const end = performance.now()
                  resolve({ mount: window.mounted, edit: end - start, write: end - first })
                },
                { once: true },
              )
              this.transaction.addEventListener('abort', () => reject(Error('Aborted')))
            }
            return req
          }
        })
        try {
          const shapes = ids.map((id, n) => ({
            id,
            type: 'geo',
            x: n * 5 + revision + 1,
            y: (n % 10) * 50,
          }))
          start = performance.now()
          if (revision) ed.updateShapes(shapes)
          else ed.createShapes(shapes)
          return await complete
        } finally {
          IDBObjectStore.prototype.put = put
        }
      },
      { count, revision, checkOnly },
    )
    if (errors.length) throw Error(errors[0])
    if (!checkOnly) revision++
    return data
  }
  await visit(0)
  const samples = []
  for (let r = -warmups; r < rounds; r++) {
    const pair = []
    for (const i of r % 2 ? [1, 0] : [0, 1]) pair[i] = await visit(i)
    if (r >= 0) samples.push(pair)
    console.log(
      'Editor',
      r,
      pair.map((v) => [v.mount, v.edit, v.write].map((x) => x.toFixed(1))),
    )
  }
  await visit(1)
  await visit(0, true)
  const results = {}
  for (const name of ['mount', 'edit', 'write']) {
    const pairs = samples.map((pair) => pair.map((x) => x[name]))
    const pct = (p) =>
      [0, 1].map((i) => pairs.map((v) => v[i]).sort((a, b) => a - b)[Math.ceil(rounds * p) - 1])
    results[name] = {
      p50: pct(0.5),
      p95: pct(0.95),
      wins: pairs.filter(([a, b]) => b < a).length,
      pairs,
    }
  }
  return {
    version,
    rounds,
    warmups,
    count,
    inputs,
    gzip,
    app: 'tldraw 5.7.0',
    reference: 'idb 7.1.1',
    candidate: sha(readFileSync(profiles[1])),
    rollback: true,
    results,
  }
})
save('tldraw-editor' + (quick ? '-quick' : ''), result)
