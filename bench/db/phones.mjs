import { build } from 'esbuild'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { createSyncServer, demoCredentials } from '@quarkstore/sync/server'
import QR from '../advanced/node_modules/qrcode/lib/index.js'
import { chromium, firefox, webkit } from 'playwright'
const host = process.argv[2] || '127.0.0.1',
  path =
    '/' +
    (/^[0-9a-f]{32}$/.test(process.env.PHONE_SESSION ?? '')
      ? process.env.PHONE_SESSION
      : randomBytes(16).toString('hex')) +
    '/'
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const demo = demoCredentials(),
  service = createSyncServer({
    file: ':memory:',
    authorize: demo.authorize,
    maxStorage: 32 * 1024 ** 2,
  })
const bundle = async (opts) =>
  (
    await build({
      ...opts,
      bundle: true,
      format: 'esm',
      minify: true,
      write: false,
      target: 'es2022',
      tsconfigRaw: {},
    })
  ).outputFiles[0].contents
const assets = {
  'phone.js': await bundle({ entryPoints: ['bench/db/phone.js'] }),
  'write.js': await bundle({
    format: 'iife',
    stdin: {
      resolveDir: process.cwd(),
      contents: `
import {database,table} from '@quarkstore/db'
self.onmessage=async e=>{
 const db=database(e.data,{version:1,tables:{items:table().primaryKey('id').index('status').index(['status','n'])}})
 try{await db.items.update('149',r=>({...r,status:'done'}));postMessage('ok')}catch(e){postMessage(String(e))}finally{db.close()}
}`,
    },
  }),
}
for (const name of ['index.js', 'worker.js', 'dist/codec.wasm'])
  assets[name] = readFileSync('packages/wasm/' + name)
const hashes = Object.fromEntries(Object.entries(assets).map(([name, bytes]) => [name, digest(bytes)]))
hashes.server = digest(readFileSync('packages/sync/dist/server.js'))
const hash = digest(JSON.stringify(hashes))
const folder = 'artifacts/devices-' + hash.slice(0, 12)
mkdirSync(folder, { recursive: true })
writeFileSync(folder + '/hashes.json', JSON.stringify(hashes, null, 2))
const server = createServer(async (req, res) => {
  try {
    if (!req.url.startsWith(path)) throw Error()
    const key = req.url.slice(path.length)
    res.setHeader('cache-control', 'no-store')
    if (key.startsWith('sync/v1?')) return service.handle(req, res)
    if (key === 'info') {
      res.setHeader('Content-Type', 'application/json')
      return res.end(JSON.stringify({ token: demo.token, hash }))
    }
    if (key === 'report' && req.method === 'POST') {
      let data = ''
      for await (const chunk of req) {
        data += chunk
        if (data.length > 10000) throw Error()
      }
      const report = JSON.parse(data)
      if (report.hash !== hash || !/^[0-9-]{5,48}$/.test(report.id)) throw Error()
      writeFileSync(
        folder + '/' + (host === '127.0.0.1' ? 'desktop-' : 'device-') + report.id + '.json',
        JSON.stringify(report, null, 2),
      )
      console.log(report.id, report.results.length, report.error || 'ok')
      return res.end('ok')
    }
    if (!key) {
      res.setHeader('Content-Type', 'text/html;charset=utf-8')
      return res.end(
        '<meta name="viewport" content="width=device-width,initial-scale=1"><title>QuarkStore test</title><body style="font:16px system-ui;background:#070f1b;color:#7af3cd;padding:5vw"><strong>QUARKSTORE / ' +
          hash.slice(0, 10) +
          '</strong><h1>Testing local storage</h1><p>Keep both devices open. This test sends synthetic data, timings and browser identification to the local test server.</p><pre style="white-space:pre-wrap"></pre><script type=module src=phone.js></script>',
      )
    }
    if (!Object.hasOwn(assets, key)) throw Error()
    res.setHeader('Content-Type', key.endsWith('wasm') ? 'application/wasm' : 'text/javascript')
    res.end(assets[key])
  } catch {
    res.writeHead(404)
    res.end()
  }
})
await new Promise((resolve) => server.listen(Number(process.env.PHONE_PORT ?? 0), host, resolve))
const url = 'http://' + host + ':' + server.address().port + path
if (host === '127.0.0.1') {
  try {
    for (const [engine, channel] of [
      [chromium],
      [firefox],
      [webkit],
      [chromium, 'chrome'],
      [chromium, 'msedge'],
    ]) {
      const browser = await engine.launch({ channel })
      try {
        console.log(channel ?? engine.name(), browser.version())
        const tabs = await Promise.all([browser.newPage(), browser.newPage()])
        await Promise.all(
          tabs.map(async (tab) => {
            tab.on('pageerror', (err) => console.log(String(err)))
            await tab.goto(url)
            await tab.waitForFunction(
              () => /passed|interrupted/.test(document.querySelector('h1').textContent),
              null,
              { timeout: 90000 },
            )
            if (!(await tab.locator('h1').textContent()).includes('passed'))
              throw Error(await tab.locator('pre').textContent())
          }),
        )
      } finally {
        await browser.close()
      }
    }
  } finally {
    server.close()
    await service.close()
  }
} else {
  await QR.toFile('artifacts/db-phones.png', url, { width: 440, margin: 3 })
  console.log(url, folder)
  setTimeout(() => {
    server.close()
    server.closeAllConnections()
    void service.close()
  }, 3600000)
}
