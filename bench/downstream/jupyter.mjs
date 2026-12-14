import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve, sep, extname } from 'node:path'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
import { chromium, firefox, webkit } from '@playwright/test'

execFileSync(
  process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
  ['bench/downstream/jupyter.py'],
  { stdio: 'inherit' },
)
const root = resolve('.cache/jupyterlite-ui')
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
const file = 'build/5079.763b908.js'
const original = readFileSync(resolve(root, file), 'utf8')
if (hash(original) !== 'b0a0f2e380fdc91434dce24df5454f3043c8a2e14c96e668af36ea7955988b48')
  throw Error('Unexpected chunk')
const map = JSON.parse(readFileSync(resolve(root, file + '.map')))
if (map.sources.length !== 1 || !map.sources[0].endsWith('/localforage/dist/localforage.js'))
  throw Error('Expected a standalone localForage chunk')
const esm = 'packages/localforage/dist/index.js'
const bundle = await build({
  stdin: {
    contents: 'import store from "./' + esm + '"; export default store',
    resolveDir: process.cwd(),
  },
  globalName: 'preview',
  bundle: true,
  format: 'iife',
  minify: true,
  target: 'es2020',
  write: false,
})
const candidate =
  original.slice(0, original.indexOf('e.exports=')) +
  bundle.outputFiles[0].text +
  'e.exports=preview.default' +
  original.slice(original.lastIndexOf('}}]);'))
const chunks = [original, candidate]
const config = JSON.parse(readFileSync(root + '/jupyter-lite.json'))
config['jupyter-config-data'].exposeAppInBrowser = true
const mime = {
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
}
let provider = 0
const server = createServer((req, res) => {
  const path = decodeURIComponent(req.url.split('?')[0])
    .replace(/^\//, '')
    .replace(/\/$/, '/index.html')
  const location = resolve(root, path)
  if (!location.startsWith(root + sep)) return res.writeHead(404).end()
  res.setHeader('Content-Type', mime[extname(path)] ?? 'application/octet-stream')
  res.setHeader('Cache-Control', path === file ? 'no-store' : 'public,max-age=3600')
  if (path === file) return res.end(chunks[provider])
  if (path === 'jupyter-lite.json') return res.end(JSON.stringify(config))
  if (path.endsWith('all_federated.json')) return res.end('[]')
  if (path.startsWith('api/translations/')) return res.end(JSON.stringify({ data: {}, message: '' }))
  if (path === 'api/contents/all.json')
    return res.end('{"name":"","path":"","type":"directory","content":[]}')
  try {
    res.end(readFileSync(location))
  } catch {
    res.writeHead(404).end()
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port

const args = process.argv.slice(2)
const quick = args.includes('--quick')
const repeat = args.includes('--repeat')
if (quick && repeat) throw Error('Choose either --quick or --repeat')
const engines = { chromium, firefox, webkit }
const report = {
  application: 'JupyterLite 0.8.8',
  created: new Date().toISOString(),
  package: hash(readFileSync(esm)),
  chunks: chunks.map(hash),
  gzip: chunks.map((c) => gzipSync(c, { level: 9 }).length),
  warmups: quick ? 1 : 2,
  rounds: quick ? 2 : repeat ? 60 : 12,
  engines: {},
}
mkdirSync('artifacts', { recursive: true })
function stats(pairs) {
  const pct = (p) =>
    [0, 1].map((i) => pairs.map((v) => v[i]).sort((a, b) => a - b)[Math.ceil(pairs.length * p) - 1])
  return { p50: pct(0.5), p95: pct(0.95), wins: pairs.filter(([a, b]) => b < a).length, pairs }
}
try {
  for (const [name, engine] of Object.entries(engines)) {
    if (args.some((a) => a in engines) ? !args.includes(name) : name !== 'chromium') continue
    const browser = await engine.launch()
    try {
      const page = await browser.newPage()
      const errors = []
      page.on('pageerror', (e) => errors.push(String(e)))
      page.on('response', (r) => {
        if (r.status() >= 400) errors.push(r.status() + ' ' + r.url())
      })
      const restore = [],
        toggle = [],
        lists = []
      let last = null
      async function visit(index, rollback = false) {
        provider = index
        await page.goto(origin + '/lab/')
        await page.waitForFunction(
          () => !!window.jupyterapp && document.body.innerText.includes('Settings'),
        )
        const row = await page.evaluate(
          async ({ index, last, rollback }) => {
            const app = window.jupyterapp
            await app.restored
            const restored = performance.now()
            const cmd = 'apputils:theme-scrollbars'
            const plugin = '@jupyterlab/apputils-extension:themes'
            const settings = app.serviceManager.settings
            const storage = await settings.storage
            if (
              storage.driver() !== 'asyncStorage' ||
              (typeof storage.close === 'function') !== !!index
            )
              throw Error('Unexpected provider or storage driver')
            const before = app.commands.isToggled(cmd)
            if (last !== null && before !== last) throw Error('Setting lost on reload')
            if (rollback) {
              if ((await settings.fetch(plugin)).settings['theme-scrollbars'] !== last)
                throw Error('Rollback failed')
              return { after: before }
            }
            const begin = performance.now()
            await app.commands.execute(cmd)
            const saved = await settings.fetch(plugin)
            const end = performance.now()
            const after = app.commands.isToggled(cmd)
            if (before === after || saved.settings['theme-scrollbars'] !== after)
              throw Error('Setting not persisted')
            const start = performance.now()
            const rows = []
            for (let i = 0; i < 3; i++) rows.push(await settings.list())
            const duration = performance.now() - start
            for (const list of rows) {
              if (
                list.ids.length !== 90 ||
                list.values.find((r) => r.id === plugin)?.settings['theme-scrollbars'] !== after
              )
                throw Error('Settings list mismatch')
            }
            return { restored, command: end - begin, lists: duration, after }
          },
          { index, last, rollback },
        )
        if (errors.length) throw Error(errors.join('\n'))
        last = row.after
        return row
      }
      for (let n = -report.warmups; n < report.rounds; n++) {
        const pair = []
        for (const i of n % 2 ? [1, 0] : [0, 1]) pair[i] = await visit(i)
        if (n >= 0) {
          restore.push(pair.map((r) => r.restored))
          toggle.push(pair.map((r) => r.command))
          lists.push(pair.map((r) => r.lists))
        }
        console.log(
          name,
          n,
          pair.map((r) => [r.restored, r.command, r.lists].map(Math.round)),
        )
      }
      // End with an explicit candidate write followed by a stock application restart.
      await visit(1)
      await visit(0, true)
      report.engines[name] = {
        version: browser.version(),
        restore: stats(restore),
        command: stats(toggle),
        lists: stats(lists),
        rollback: true,
      }
      writeFileSync(
        'artifacts/jupyterlite' + (quick ? '-quick' : repeat ? '-repeat' : '') + '.json',
        JSON.stringify(report, null, 2) + '\n',
      )
    } finally {
      await browser.close()
    }
  }
} finally {
  server.close()
}
