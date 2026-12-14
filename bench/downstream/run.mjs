import { build } from 'esbuild'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { cpus, platform, arch } from 'node:os'
import { chromium, firefox, webkit } from '@playwright/test'
import { npm } from '../../scripts/packages.mjs'
import { measure } from './browser.js'

const cache = resolve('.cache/downstream')
const engines = { chromium, firefox, webkit }
const args = process.argv.slice(2)
const quick = args.includes('--quick')
const repeat = args.includes('--repeat')
const selected = Object.keys(engines).filter((name) => args.includes(name))
const settings = {
  rounds: quick ? 2 : repeat ? 100 : 20,
  warmups: quick ? 1 : 3,
  plugins: 96,
  files: 48,
  fileBytes: 4096,
  libraryItems: 64,
}
const revision = '3eeb6026bc7f25884491fbadc1941aaffe0ed104'
const digest = (data) => createHash('sha256').update(data).digest('hex')
const sizes = {}
mkdirSync(cache, { recursive: true })
mkdirSync('artifacts', { recursive: true })
for (const file of ['package.json', 'package-lock.json'])
  copyFileSync('bench/downstream/' + file, cache + '/' + file)
npm(
  ['ci', '--ignore-scripts', '--workspaces=false', '--no-audit', '--no-fund', '--prefer-offline'],
  cache,
)
await import('./typecheck.mjs')
const jupyterFile = cache + '/node_modules/@jupyterlite/services/lib/settings/settings.js'
if (
  digest(readFileSync(jupyterFile)) !==
  '6d3712cac2285f10ed1d53bb16d8bb714700817a1328da687630ea5e341f9432'
)
  throw Error('Wrong JupyterLite service')
async function source(path, expected) {
  const r = await fetch(
    'https://raw.githubusercontent.com/excalidraw/excalidraw/' + revision + '/excalidraw-app/' + path,
    { signal: AbortSignal.timeout(30000) },
  )
  const code = await r.text()
  if (!r.ok || digest(code) !== expected) throw Error('Unverified Excalidraw source ' + path)
  return code
}
const [data, constants, tabSync] = await Promise.all([
  source('data/LocalData.ts', 'fbcdffc593fcf34de128d3f4d69bdfb37ce0ba2ec5f33cc25f68e64a18ea8933'),
  source('app_constants.ts', 'f231748399fc196f0e1512c46e4b9c233d6516bfcdc215aaa00b7696ef3180e5'),
  source('data/tabSync.ts', '8130dc293e17a3b002a88f377e13d9d5802afe5f3244b0e46b5e2aa252fc8928'),
])
function between(start, end) {
  const a = data.indexOf(start),
    b = data.indexOf(end, a)
  if (a < 0 || b < 0) throw Error('Missing Excalidraw method')
  return data.slice(a, b)
}
// Compile the original adapter and file callbacks without importing canvas/UI code.
// Only the storage constants, synchronization helper and a read barrier are needed.
const parts = Object.fromEntries(
  ['IDB_LIBRARY', 'VERSION_FILES', 'VERSION_DATA_STATE'].map((k) => [
    k,
    constants.match(new RegExp(k + ': "([^"]+)"'))[1],
  ]),
)
const drawing = [
  'import { get, set, getMany, setMany, createStore } from "idb-keyval"',
  'const STORAGE_KEYS=' + JSON.stringify(parts),
  tabSync.replace('import { STORAGE_KEYS } from "../app_constants";', ''),
  data.match(/const filesStore = createStore\([^;]+;/)[0],
  'export const files={' + between('getFiles(ids) {', '\n  });') + '}',
  between('export class LibraryIndexedDBAdapter', '/** LS Adapter'),
  'export const barrier=()=>get("file-0",filesStore)',
].join('\n')
const jupyter =
  'export {Settings} from "@jupyterlite/services/lib/settings/settings.js"; export {default as storage} from "localforage"'
async function bundle(contents, globalName, alias = {}) {
  const out = await build({
    stdin: { contents, loader: 'ts', resolveDir: cache },
    bundle: true,
    format: 'iife',
    globalName,
    write: false,
    alias,
    minify: true,
    legalComments: 'none',
    target: 'es2020',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  return out.outputFiles[0].text
}
const scripts = []
for (const name of ['Reference', 'Candidate']) {
  const alias =
    name === 'Reference'
      ? {}
      : {
          localforage: resolve('packages/localforage/dist/index.js'),
          'idb-keyval': resolve('packages/idb-keyval/dist/index.js'),
        }
  for (const [app, source] of Object.entries({ jupyter, drawing })) {
    const js = await bundle(source, 'Application', alias)
    sizes[app] ??= []
    sizes[app].push(gzipSync(js, { level: 9 }).length)
  }
  scripts.push(await bundle(jupyter + '\n' + drawing, name, alias))
}
scripts.push(await bundle('export {default} from "localforage-memoryStorageDriver"', 'Memory'))
const output = {
  revision,
  created: new Date().toISOString(),
  harness: digest(readFileSync('bench/downstream/browser.js')),
  packages: Object.fromEntries(
    ['localforage', 'idb-keyval'].map((id) => [
      id,
      digest(readFileSync('packages/' + id + '/dist/index.js')),
    ]),
  ),
  jupyterlite: '0.8.8',
  localforage: '1.10.0',
  keyval: '6.3.0',
  settings,
  sizes,
  system: [platform(), arch(), cpus()[0].model],
  node: process.version,
  inputs: scripts.map(digest),
  results: {},
}
const plugins = Array.from({ length: settings.plugins }, (_, i) => ({
  id: '@test/plugin-' + i,
  raw: '{}',
  schema: { properties: {} },
}))
const server = createServer((req, res) => {
  const file = req.url.split('?')[0]
  if (file === '/') {
    res.setHeader('Content-Type', 'text/html')
    return res.end('<!doctype html><title>Downstream storage checks</title>')
  }
  if (file.endsWith('/all.json') || file.endsWith('/all_federated.json')) {
    res.setHeader('Content-Type', 'application/json')
    res.setHeader('Cache-Control', 'public, max-age=3600')
    return res.end(JSON.stringify(file.endsWith('/all.json') ? plugins : []))
  }
  res.writeHead(404).end()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
function percentile(values, p) {
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1]
}
console.log(sizes)
try {
  for (const [name, engine] of Object.entries(engines)) {
    if (selected.length && !selected.includes(name)) continue
    const browser = await engine.launch()
    try {
      const page = await browser.newPage({ serviceWorkers: 'block' })
      const errors = []
      page.on('pageerror', (err) => {
        errors.push(String(err))
        console.error(err.message)
      })
      page.on('console', (msg) => {
        if (msg.text().startsWith('Completed ')) console.log(name, msg.text())
        if (msg.type() === 'error' && !msg.text().includes('404')) errors.push(msg.text())
      })
      await page.goto(origin)
      for (const content of scripts) await page.addScriptTag({ content })
      const results = await page.evaluate(measure, settings)
      if (errors.length) throw Error(errors[0])
      for (const [task, run] of Object.entries(results)) {
        const { samples } = run
        run.p50 = [0, 1].map((i) =>
          percentile(
            samples.map((pair) => pair[i]),
            0.5,
          ),
        )
        run.p95 = [0, 1].map((i) =>
          percentile(
            samples.map((pair) => pair[i]),
            0.95,
          ),
        )
        run.wins = samples.filter(([a, b]) => b < a).length
        run.delta = percentile(
          samples.map(([a, b]) => b - a),
          0.5,
        )
        console.log(
          name,
          task,
          run.p50.map((x) => x.toFixed(2)),
          run.wins,
          run.transactions,
        )
      }
      output.results[name] = { version: browser.version(), results }
      writeFileSync(
        'artifacts/downstream' +
          (selected.length ? '-' + selected.join('-') : '') +
          (quick ? '-quick' : repeat ? '-repeat' : '') +
          '.json',
        JSON.stringify(output, null, 2) + '\n',
      )
    } finally {
      await browser.close()
    }
  }
} finally {
  server.close()
}
