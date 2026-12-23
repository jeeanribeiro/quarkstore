import {
  validCommitProfile,
  validWriterProfile,
  validTrace,
  validStartup,
  validLifecycle,
} from './check-commits.mjs'
import { createStartup } from './startup-server.mjs'
import { build } from 'esbuild'
import { openOrigins } from './cold-origins.mjs'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { createSyncServer, demoCredentials } from '@quarkstore/sync/server'
import { baseline, previousSource } from './baseline.mjs'
import { flat } from './source.mjs'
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
  'trial.js': await bundle({ entryPoints: ['bench/db/first-open.js'] }),
  'probe.js': await bundle({ entryPoints: ['bench/db/cold-probe.js'] }),
  'cold-client.js': await bundle({ entryPoints: ['bench/db/cold-client.js'] }),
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
const session = digest(path).slice(0, 16)
let group = session
let previous
try {
  previous = await previousSource()
} catch {
  console.warn('Previous revision unavailable. Running without a historical comparison.')
}
if (previous) assets['before.js'] = await bundle({ stdin: { contents: previous, loader: 'ts' } })
for (const name of ['index.js', 'worker.js', 'dist/codec.wasm'])
  assets[name] = readFileSync('packages/wasm/' + name)
const hashes = Object.fromEntries(Object.entries(assets).map(([name, bytes]) => [name, digest(bytes)]))
hashes.server = digest(await flat('./packages/sync/dist/server.js'))
const hash = digest(JSON.stringify(hashes))
const folder = 'artifacts/devices-' + hash.slice(0, 12)
mkdirSync(folder, { recursive: true })
writeFileSync(folder + '/hashes.json', JSON.stringify(hashes, null, 2))
const reports = new Map()
const trials = await openOrigins(host, path, assets['probe.js'])
const server = createServer(async (req, res) => {
  try {
    if (!req.url.startsWith(path)) throw Error()
    const key = req.url.slice(path.length)
    res.setHeader('cache-control', 'no-store')
    if (key.startsWith('sync/v1?')) return service.handle(req, res)
    if (key === 'info') {
      res.setHeader('Content-Type', 'application/json')
      return res.end(
        JSON.stringify({
          token: demo.token,
          cold: trials.urls,
          sharedFile: process.env.TRACKED === '1',
          trace: startup.count === 36,
          hash,
          session,
          group,
          baseline: previous ? baseline : null,
        }),
      )
    }
    if (key === 'report' && req.method === 'POST') {
      let data = ''
      for await (const chunk of req) {
        data += chunk
        if (data.length > 192 * 1024) throw Error()
      }
      const report = JSON.parse(data)
      if (report.hash !== hash || report.session !== session || !/^[0-9-]{5,48}$/.test(report.id))
        throw Error()
      if (!report.diagnostic) {
        const run = startup.runs.get(report.startup)
        if (
          !run ||
          run.samples.length !== startup.count ||
          run.ua !== report.ua ||
          (run.device && run.device !== report.id)
        )
          throw Error()
        run.device = report.id
        report.times.top = run.samples
        report.hidden ||= run.hidden
      }
      writeFileSync(
        folder +
          '/' +
          (report.diagnostic ? 'diagnostic-' : host === '127.0.0.1' ? 'desktop-' : 'device-') +
          report.id +
          '.json',
        JSON.stringify(report, null, 2),
      )
      if (host === '127.0.0.1') reports.set(report.id, report)
      console.log(report.id, report.results.length, report.error || 'ok')
      return res.end('ok')
    }
    if (key === 'cold') {
      res.setHeader('Content-Type', 'text/html;charset=utf-8')
      return res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Cold open</title><body style="font:16px system-ui;background:#070f1b;color:#7af3cd;padding:5vw"><h1>Comparing first opens</h1><p>Keep this page visible. Only timings, test identifiers and browser version go to the local test server.</p><pre></pre>
      <script type=module>
      import {compareOpens} from './cold-client.js'
      const info=await(await fetch('info')).json(), log=document.querySelector('pre')
      const result={session:info.session,hash:info.hash,id:Array.from(crypto.getRandomValues(new Uint32Array(3))).join('-'),ua:navigator.userAgent,results:[],times:{},diagnostic:true,hidden:document.hidden}
      document.addEventListener('visibilitychange',()=>{result.hidden ||= document.hidden})
      try{
        result.times.cold=await compareOpens(info.cold,r=>log.textContent+=r.engine+' '+r.open+' ms\\n')
        result.results.push('Cold open comparison')
      }catch(e){result.error=String(e);log.textContent+=String(e)}
      const response=await fetch('report',{method:'POST',body:JSON.stringify(result)})
      document.querySelector('h1').textContent=response.ok&&!result.error?'Report received':'Test interrupted'
      </script>`)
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
const startup = await createStartup(host, assets['trial.js'], url)
if (host === '127.0.0.1') {
  try {
    for (const [engine, channel] of [
      [chromium],
      [firefox],
      [webkit],
      [chromium, 'chrome'],
      [chromium, 'msedge'],
    ]) {
      group = session + '-' + (channel ?? engine.name())
      const browser = await engine.launch({ channel })
      try {
        console.log(channel ?? engine.name(), browser.version())
        reports.clear()
        const tabs = await Promise.all([browser.newPage(), browser.newPage()])
        await Promise.all(
          tabs.map(async (tab) => {
            tab.on('pageerror', (err) => console.log(String(err)))
            tab.on('console', (message) => {
              if (message.type() === 'error') console.log(message.text())
            })
            await tab.goto(startup.url, { waitUntil: 'commit' })
            // This deadline covers the entire desktop rehearsal, including
            // 36 navigations. Protocol 8 runs 100 write passes instead of 40.
            const timeout = previous && startup.count === 36 ? 1_200_000 : 480_000
            await tab.getByRole('heading', { name: /passed|interrupted/i }).waitFor({ timeout })
            if (!(await tab.locator('h1').textContent()).includes('passed'))
              throw Error(await tab.locator('pre').textContent())
          }),
        )
        if (reports.size !== 2) throw Error('Expected two independent reports')
        for (const result of reports.values()) {
          const { series, protocol } = result.times.paired
          if (
            protocol !== (previous ? (startup.count === 36 ? 8 : startup.count === 18 ? 5 : 4) : 3) ||
            (protocol === 8 &&
              (!validLifecycle(result.times.paired.lifecycle) ||
                !validTrace(result.times.paired.trace, protocol) ||
                !validStartup(result.times.top, 36))) ||
            (previous &&
              !validCommitProfile(
                result.times.paired.commits,
                protocol === 8 ? 100 : protocol === 5 ? 40 : 24,
              )) ||
            (previous &&
              startup.count >= 18 &&
              !validWriterProfile(result.times.paired.writers, protocol === 8 ? 100 : 40, true)) ||
            !series.native ||
            !series.current.reopen ||
            !series.current.singleGet ||
            (previous && !series.previous)
          )
            throw Error('Missing provider')
          for (const provider of Object.values(series)) {
            for (const metric of Object.keys(series.current)) {
              const count = ['open', 'reopen', 'insert150', 'total150'].includes(metric) ? 6 : 24
              if (
                provider[metric]?.length !== count ||
                provider[metric].some((t) => !Number.isFinite(t) || t < 0)
              )
                throw Error('Invalid trial series ' + metric)
            }
          }
          if (result.times.top?.length !== startup.count) throw Error('Incomplete top-level trials')
          if (result.times.cold?.length !== 8)
            throw Error(result.times.coldError || 'Incomplete open comparison')
          if (reports.get(result.times.peer)?.times.peer !== result.id)
            throw Error('Peer evidence mismatch')
        }
      } finally {
        await browser.close()
      }
    }
  } finally {
    startup.close()
    trials.close()
    server.close()
    await service.close()
  }
} else {
  await QR.toFile('artifacts/db-phones.png', startup.url, { width: 440, margin: 3 })
  await QR.toFile('artifacts/db-cold.png', url + 'cold', { width: 440, margin: 3 })
  console.log(startup.url, folder, session, url)
  setTimeout(() => {
    startup.close()
    trials.close()
    server.close()
    server.closeAllConnections()
    void service.close()
  }, 3600000)
}
