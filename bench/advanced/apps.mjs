import { build } from 'esbuild'
import { readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { gzipSync } from 'node:zlib'
import { cpus, platform } from 'node:os'
import { home, fixtures, args, targets, engines, run, pathFor, sha, save } from './tools.mjs'

const quick = args.includes('--quick')
const repeat = args.includes('--repeat')
if (
  repeat &&
  (quick ||
    args.includes('--legacy') ||
    engines.join() !== 'firefox' ||
    targets.length !== 1 ||
    args.includes('--snapshot'))
)
  throw Error('Use --repeat with one current baseline and Firefox only')
const snapshotOnly = args.includes('--snapshot')
if (
  snapshotOnly &&
  (quick ||
    targets.length !== 1 ||
    targets[0] !== 'idb' ||
    engines.length !== 1 ||
    !['firefox', 'chromium'].includes(engines[0]))
)
  throw Error('Use --snapshot only with idb firefox or idb chromium')
const legacy = args.includes('--legacy')
const previous = args.includes('--previous')
const control = args.includes('--control')
if (previous && (!snapshotOnly || legacy || control))
  throw Error('Use --previous with an idb snapshot comparison')
const reversed = args.includes('--reversed')
if ((control || reversed) && (!snapshotOnly || legacy || (control && reversed)))
  throw Error('Use --control or --reversed with idb firefox --snapshot only')
const folder = '.cache/advanced/'
mkdirSync(folder, { recursive: true })
async function verified(name, url, hash) {
  const file = folder + name
  if (!existsSync(file)) {
    const r = await fetch(url, { signal: AbortSignal.timeout(60000) })
    if (!r.ok) throw Error('Cannot load ' + url)
    const bytes = Buffer.from(await r.arrayBuffer())
    if (sha(bytes) !== hash) throw Error('Input hash mismatch ' + name)
    writeFileSync(file, bytes)
  }
  const data = readFileSync(file)
  if (sha(data) !== hash) throw Error('Input hash mismatch ' + name)
  return file
}
async function drawing() {
  const tgz = await verified(
    'tldraw-editor-5.7.0.tgz',
    'https://registry.npmjs.org/@tldraw/editor/-/editor-5.7.0.tgz',
    'd341a1de7af4b930231843fcfad203297a6b48bb664236935674373df019b5f6',
  )
  const code = execFileSync(
    'tar',
    ['-xOf', tgz, 'package/dist-esm/lib/utils/sync/LocalIndexedDb.mjs'],
    { encoding: 'utf8' },
  )
  return {
    tldraw: code,
    workbox:
      "export { QueueDb } from 'workbox-background-sync/lib/QueueDb.js'; export { CacheTimestampsModel } from 'workbox-expiration/models/CacheTimestampsModel.js'",
  }
}
async function make(code, alias, globalName) {
  const bundle = await build({
    stdin: { contents: code, resolveDir: home, loader: 'ts' },
    target: 'es2020',
    alias,
    bundle: true,
    format: 'iife',
    write: false,
    globalName,
    legalComments: 'none',
    minify: true,
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  return bundle.outputFiles[0].text
}
function pct(values, p) {
  return [...values].sort((a, b) => a - b)[Math.ceil(p * values.length) - 1]
}
async function measure({ warmups, rounds, compact, snapshotOnly, reversed }) {
  // Reverse the connection opened first and the initial seeding provider.
  // Always store the original time in column zero, even in reversed runs.
  const providers = [window.Reference, window.Candidate]
  const cases = await window.Workload.setup(reversed ? providers.reverse() : providers, compact)
  const results = {}
  for (const [label, work] of Object.entries(cases)) {
    if (snapshotOnly && label !== 'snapshot') continue
    const samples = []
    for (let r = -warmups; r < rounds; r++) {
      const pair = []
      for (const i of r % 2 ? [1, 0] : [0, 1]) {
        await work.prepare?.(i)
        const start = performance.now()
        const result = await work.run(i)
        pair[reversed ? 1 - i : i] = performance.now() - start
        await work.verify(i, result)
      }
      if (r >= 0) samples.push(pair)
    }
    results[label] = samples
    console.log('QS: ' + label + ' verified')
  }
  return results
}

for (const id of targets) {
  const app = id === 'idb' ? await drawing() : await chat()
  const code = Object.values(app).join('\n')
  const sizes = {},
    scripts = []
  const entry = pathFor(id, control)
  const baseline = 'a8901bd762ec730a7cc9adb0aed187b7bfbe9165'
  const old = home + '/.cache/idb-previous.js'
  if (previous) {
    mkdirSync(home + '/.cache', { recursive: true })
    const input = execFileSync('git', ['show', baseline + ':packages/idb/src/index.js'], {
      encoding: 'utf8',
    })
    const prev = await build({
      stdin: { contents: input },
      bundle: true,
      target: 'es2020',
      format: 'esm',
      write: false,
    })
    writeFileSync(old, prev.outputFiles[0].text)
  }
  const ref = previous
    ? old
    : legacy
      ? fixtures + '/' + id + (id === 'idb' ? '/build/index.js' : '/dist/dexie.mjs')
      : pathFor(id, true)
  for (const [i, path] of [ref, entry].entries()) {
    for (const [name, code] of Object.entries(app)) {
      const bundle = await make(code, { [id]: path }, 'Integration')
      ;(sizes[name] ??= []).push(gzipSync(bundle, { level: 9 }).length)
    }
    scripts.push(await make(code, { [id]: path }, i ? 'Candidate' : 'Reference'))
  }
  const setup = id === 'idb' ? 'setupIdb' : 'setupDexie'
  const workload = await make(
    'export { ' + setup + ' as setup } from "./' + id + '-workload.js"',
    {},
    'Workload',
  )
  const report = {
    created: new Date().toISOString(),
    platform: platform(),
    cpu: cpus()[0].model,
    reference: previous
      ? baseline
      : JSON.parse(readFileSync((legacy ? fixtures : 'node_modules') + '/' + id + '/package.json'))
          .version,
    ...(control
      ? { control: 'two bundles of the original', controlHash: sha(readFileSync(entry)) }
      : { candidate: sha(readFileSync(entry)) }),
    inputs: scripts.map(sha),
    workload: sha(workload),
    sizes,
    engines: {},
  }
  console.log(id, report.reference, sizes)
  for (const name of engines) {
    const compact = name === 'webkit' && platform() === 'win32'
    const options = {
      compact,
      ...(snapshotOnly ? { snapshotOnly: true } : {}),
      ...(reversed ? { reversed: true } : {}),
      rounds: snapshotOnly || repeat ? 100 : quick ? 2 : compact ? 10 : 20,
      warmups: snapshotOnly || repeat ? 5 : quick ? 1 : compact ? 2 : 3,
    }
    const measured = await run(name, {}, async (page, version) => {
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      for (const content of [...scripts, workload]) await page.addScriptTag({ content })
      const results = await page.evaluate(measure, options)
      if (errors.length) throw Error(errors[0])
      return { version, options, results }
    })
    const summary = {}
    for (const [label, values] of Object.entries(measured.results)) {
      const percentile = (p) =>
        [0, 1].map((i) =>
          pct(
            values.map((pair) => pair[i]),
            p,
          ),
        )
      const stats = {
        p50: percentile(0.5),
        p95: percentile(0.95),
        wins: values.filter(([a, b]) => b < a).length,
        delta: pct(
          values.map(([a, b]) => b - a),
          0.5,
        ),
        samples: values,
      }
      console.log(
        name,
        label,
        stats.p50.map((n) => n.toFixed(2)).join(' -> '),
        stats.wins + '/' + values.length,
      )
      summary[label] = stats
    }
    report.engines[name] = { ...measured, results: summary }
    save(
      id +
        '-apps' +
        (legacy ? '-legacy' : '') +
        (quick ? '-quick' : '') +
        (engines.length === 3 ? '' : '-' + engines.join('-')) +
        (snapshotOnly ? '-snapshot' : repeat ? '-repeat' : '') +
        (previous ? '-previous' : '') +
        (control ? '-control' : reversed ? '-reversed' : ''),
      report,
    )
  }
}

async function chat() {
  const base =
    'https://raw.githubusercontent.com/lobehub/lobe-chat/acfbbf25623cab2f834bb567c2c70ba5b5acb4b1/src/database/client/'
  const sources = [
    ['models/message.ts', '3fff9acfce5160cdedd287c4963fd6d0e7e7d7426fe839ebff73624384159fdc'],
    ['core/model.ts', '78a2b41d33d36b7a3c83060196768418c1eabb52b2fd5ad4bf002bbb6d68a28f'],
    ['core/schemas.ts', '1b4f520514bfb966106d7a13aca5bfa2939abc043915a98c7452784dceebd52a'],
    ['core/sync.ts', 'c6c277fc92172053a999e8aad887461fa0f37b2242262241db94b74c7cfc1204'],
  ]
  const [message, model, schemas, sync] = await Promise.all(
    sources.map(async ([path, hash]) =>
      readFileSync(await verified(path.split('/')[1], base + path, hash), 'utf8'),
    ),
  )
  // Execute the actual model methods and schema for a new local DB. The offline
  // DataSync instance starts without a collaborative document, as in the app.
  const part = (source, first, last) => {
    const start = source.indexOf(first),
      end = source.indexOf(last, start)
    if (start < 0 || end < 0) throw Error('Missing application code')
    return source.slice(start, end)
  }
  const app = [
    'import Dexie from "dexie"',
    schemas,
    'export const browserDB=new Dexie("messages-fixture"); browserDB.version(9).stores(dbSchemaV9)',
    'const dataSync={_ydoc:null,' + part(sync, 'transact(fn:', '  getYMap') + '}',
    'const DB_MessageSchema=undefined',
    model.slice(model.indexOf('export class BaseModel')),
    message.slice(message.indexOf('class _MessageModel')),
  ].join('\n')
  return { lobeChat: app }
}
