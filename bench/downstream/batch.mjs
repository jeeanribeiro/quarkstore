import { build, transform } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import * as pw from 'playwright'
import { drawing, revision } from './excalidraw.mjs'

const digest = (x) => createHash('sha256').update(x).digest('hex')
mkdirSync('artifacts', { recursive: true })
const start = drawing.indexOf('await Promise.all(')
const stop = drawing.indexOf('return { savedFiles, erroredFiles', start)
if (start < 0 || stop < start) throw Error('Expected the pinned file callbacks')
const workerCode = readFileSync('packages/idb-keyval/dist/batch-worker.js')
const workerBytes = gzipSync(workerCode, { level: 9 }).length
const optimized =
  'import {createBatchWriter, preferBatchWorker, getManyDense as getMany} from "@quarkstore/idb-keyval/batch"\n' +
  drawing
    .slice(0, start)
    .replace('getMany, ', '')
    .replace(
      'const filesStore = createStore("files-db", "files-store");',
      'export const threaded=preferBatchWorker();const writer=createBatchWriter("files-db","files-store",threaded?()=>new Worker("/batch-worker.js"):undefined);const filesStore=writer.store;',
    ) +
  `
    const entries = [...addedFiles]
    const result = await writer.write(entries)
    for (let i = 0; i < entries.length; i++) {
      const [id, file] = entries[i]
      if (result[i].status === 'fulfilled') savedFiles.set(id,file)
      else erroredFiles.set(id, true)
    }
  ` +
  drawing.slice(stop)
const old = execFileSync(
  'git',
  ['show', 'a8901bd762ec730a7cc9adb0aed187b7bfbe9165:packages/idb-keyval/src/index.ts'],
  { encoding: 'utf8' },
)
const previous = resolve('artifacts/keyval-a8901bd.js')
writeFileSync(previous, (await transform(old, { loader: 'ts', target: 'es2020', format: 'esm' })).code)
const providers = ['Stock', 'Previous', 'Current', 'Optimized']
const sizes = [],
  scripts = []
for (const [i, name] of providers.entries()) {
  const alias =
    i === 0 ? {} : { 'idb-keyval': i === 1 ? previous : resolve('packages/idb-keyval/dist/index.js') }
  const out = await build({
    stdin: { contents: i === 3 ? optimized : drawing, loader: 'ts', resolveDir: process.cwd() },
    bundle: true,
    format: 'iife',
    globalName: 'Application',
    write: false,
    alias,
    minify: true,
    legalComments: 'none',
    target: 'es2020',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const code = out.outputFiles[0].text
  scripts.push(code + ';window.' + name + '=Application;')
  sizes.push(gzipSync(code, { level: 9 }).length)
}
async function experiment(rounds) {
  const ids = Array.from({ length: 48 }, (_, i) => 'file-' + i)
  const addedFiles = new Map(
    ids.map((id, i) => [
      id,
      {
        id,
        created: i + 1,
        mimeType: 'image/png',
        dataURL: 'data:image/png;base64,' + 'A'.repeat(4096),
      },
    ]),
  )
  const stats = []
  const check = (v) => {
    if (!v) throw Error('Mismatched data')
  }
  const verify = ({ loadedFiles, erroredFiles }) =>
    check(
      loadedFiles.length === 48 &&
        !erroredFiles.size &&
        loadedFiles.every(
          (v, i) =>
            v.id === ids[i] &&
            v.created === addedFiles.get(v.id).created &&
            v.dataURL === addedFiles.get(v.id).dataURL &&
            v.lastRetrieved > 0,
        ),
    )
  const apps = [Stock, Previous, Current, Optimized]
  const order = [
    [0, 1, 3, 2],
    [1, 2, 0, 3],
    [2, 3, 1, 0],
    [3, 0, 2, 1],
  ]
  let revision = 1000
  const firstSave = []
  for (const a of apps) {
    const start = performance.now()
    const saved = await a.files.saveFiles({ addedFiles })
    firstSave.push(performance.now() - start)
    check(saved.savedFiles.size === 48 && !saved.erroredFiles.size)
  }
  for (const method of ['load', 'save']) {
    const variants = [0, 1, 2, 3]
    const samples = []
    for (let j = -4; j < rounds; j++) {
      const row = []
      for (const k of order[(j + 4) % 4]) {
        const app = apps[variants[k]]
        if (method === 'load') {
          const list = []
          const start = performance.now()
          for (let i = 0; i < 3; i++) {
            const v = await app.files.getFiles(ids)
            const r = await app.barrier()
            check(r.lastRetrieved === v.loadedFiles[0].lastRetrieved)
            list.push(v)
          }
          row[k] = performance.now() - start
          list.forEach(verify)
        } else {
          addedFiles.get(ids[0]).created = ++revision
          const start = performance.now()
          const saved = await app.files.saveFiles({ addedFiles })
          row[k] = performance.now() - start
          check(!saved.erroredFiles.size && saved.savedFiles.size === 48)
          const other = apps[k === 0 ? 1 : 0]
          verify(await other.files.getFiles(ids))
          await other.barrier()
        }
      }
      if (j >= 0) samples.push(row)
    }
    const pct = (p) =>
      variants.map(
        (_, k) =>
          +samples
            .map((x) => x[k])
            .sort((a, b) => a - b)
            [Math.ceil(samples.length * p) - 1].toFixed(2),
      )
    stats.push({
      method,
      variants,
      p50: pct(0.5),
      p95: pct(0.95),
      wins: samples.filter((v) => v[3] < v[2]).length,
      samples,
    })
  }
  const partial = []
  for (const index of [0, 1, 2, 3]) {
    const bad = ids[23],
      previous = addedFiles.get(bad).created
    const entries = new Map([...addedFiles].map(([id, file]) => [id, { ...file, created: ++revision }]))
    entries.get(bad).invalid = () => 0
    const res = await apps[index].files.saveFiles({ addedFiles: entries })
    check(
      res.savedFiles.size === 47 &&
        !res.savedFiles.has(bad) &&
        res.erroredFiles.size === 1 &&
        res.erroredFiles.has(bad),
    )
    const again = await apps[index === 0 ? 1 : 0].files.getFiles(ids)
    await apps[index === 0 ? 1 : 0].barrier()
    check(
      again.loadedFiles.length === 48 &&
        again.loadedFiles.every(
          (row) => row.created === (row.id === bad ? previous : entries.get(row.id).created),
        ),
    )
    partial.push({ index, saved: res.savedFiles.size, failed: res.erroredFiles.size, unchanged: true })
  }
  return { stats, partial, firstSave, threaded: Optimized.threaded }
}
const repeat = process.argv.includes('--repeat')
const rounds = repeat ? 100 : 40
const report = {
  revision,
  rounds,
  worker: { gzip: workerBytes, sha256: digest(workerCode) },
  providers,
  sizes,
  sources: scripts.map(digest),
  engines: {},
}
console.log('gzip', sizes)
for (const channel of [
  'chromium',
  'firefox',
  'webkit',
  ...(process.argv.includes('--installed') ? ['chrome', 'msedge'] : []),
]) {
  if (repeat && channel !== 'chromium') continue
  const browser = pw[channel] ? await pw[channel].launch() : await pw.chromium.launch({ channel })
  try {
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(String(e)))
    await page.route('https://test.invalid/**', (r) =>
      r.request().url().endsWith('/batch-worker.js')
        ? r.fulfill({ contentType: 'text/javascript', body: workerCode })
        : r.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><title>Excalidraw storage</title>',
          }),
    )
    await page.goto('https://test.invalid/')
    for (const content of scripts) await page.addScriptTag({ content })
    const { stats, partial, firstSave, threaded } = await page.evaluate(experiment, rounds)
    if (errors.length) throw Error(errors.join(','))
    report.engines[channel] = { version: browser.version(), stats, partial, firstSave, threaded }
    console.log(
      channel,
      stats.map(({ method, p50, p95, wins }) => [method, p50, p95, wins]),
    )
    writeFileSync(
      repeat ? 'artifacts/excalidraw-batch-chromium-repeat.json' : 'artifacts/excalidraw-batch.json',
      JSON.stringify(report, null, 2),
    )
  } finally {
    await browser.close()
  }
}
