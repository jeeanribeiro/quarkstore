import { build } from 'esbuild'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { readFileSync, mkdirSync } from 'node:fs'
import { complete as databases, completeCurrent, latestReport } from './device-results.mjs'
import { isIPv4 } from 'node:net'
import { resolve } from 'node:path'
import { checkout, pathFor, sha, save, run, engines } from './tools.mjs'

const all = process.argv.includes('--all')
const prefix = all ? 'all' : 'database'
const complete = all ? completeCurrent : databases
const { cwd } = checkout('dexie')
const script = (
  await build({
    entryPoints: [all ? 'bench/advanced/all-phone.js' : 'bench/advanced/phone.js'],
    globalName: 'Device',
    alias: { idb: pathFor('idb', true) },
    bundle: true,
    write: false,
    format: 'iife',
    minify: true,
    target: 'es2020',
    nodePaths: [resolve('bench/editor/node_modules')],
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'hooks',
        setup(b) {
          b.onResolve({ filter: /^hooks-fixture$/ }, () => ({
            path: cwd + '/libs/dexie-react-hooks/src/index.ts',
          }))
          b.onResolve({ filter: /^dexie$/ }, ({ importer }) => ({
            path: pathFor('dexie', !importer.includes('dexie-react-hooks')),
          }))
        },
      },
    ],
  })
).outputFiles[0].text
const inputs = Object.fromEntries(
  (all ? ['core', 'localforage', 'idb-keyval', 'idb', 'dexie'] : ['idb', 'dexie']).map((k) => [
    k,
    sha(readFileSync(pathFor(k, false))),
  ]),
)
if (all)
  for (const extension of ['export-import', 'portable-blobs'])
    inputs[extension] = sha(readFileSync('packages/dexie/dist/' + extension + '.js'))
if (all)
  for (const file of ['batch', 'store', 'compact', 'batch-worker'])
    inputs['keyval-' + file] = sha(readFileSync('packages/idb-keyval/dist/' + file + '.js'))
const worker = all ? readFileSync('packages/idb-keyval/dist/batch-worker.js') : undefined
const buildId = sha(all ? script + inputs['keyval-batch-worker'] : script).slice(0, 16)
const host = process.argv.slice(2).find((arg) => arg !== '--all')
if (host === '--reports') {
  // An older pass cannot clear a more recent failure or a missing run.
  for (const device of ['ios', 'android']) {
    const latest = latestReport('artifacts', device, buildId, inputs, prefix)
    if (!latest || latest.failed || !complete(latest)) {
      console.error(
        device,
        latest?.failed || (latest ? 'incomplete result' : 'no result for build ' + buildId),
      )
      process.exitCode = 1
    } else console.log(device, latest.client.join(' '), latest.checks.length, 'checks passed')
  }
} else if (!host) {
  const results = {}
  for (const engine of engines) {
    results[engine] = await run(
      engine,
      all ? { '/batch-worker.js': worker } : {},
      async (page, version) => {
        await page.addScriptTag({ content: script })
        const { checks, observed } = await page.evaluate(async () => {
          const observed = {}
          return { checks: await Device.check(observed), observed }
        })
        if (!complete({ checks, observed })) throw Error('Missing device checks')
        return { version, checks, observed }
      },
    )
    console.log(engine, results[engine].checks.length)
  }
  save(prefix + '-devices-desktop', { inputs, results })
} else {
  if (!isIPv4(host) || !/^(127\.0\.0\.1$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host))
    throw Error('Use a private IPv4 address')
  const token = process.env.QUARKSTORE_TEST_TOKEN || randomBytes(18).toString('base64url')
  if (!/^[a-zA-Z0-9_-]{24}$/.test(token)) throw Error('Expected 24 URL-safe characters')
  const { default: qr } = await import('qrcode')
  mkdirSync('artifacts', { recursive: true })
  const path = '/' + token
  const runMs = 30 * 60 * 1000
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>QuarkStore test</title>
 <style>body{max-width:480px;margin:12vh auto;padding:24px;background:#0c1422;color:white;font:18px/1.55 system-ui}h1{color:#6bf4bb}small{color:#b8cadf}output{display:block;margin:30px 0}</style>
 <small>QuarkStore · ${all ? 'Core, localForage, idb-keyval, idb and Dexie' : 'Database previews'}</small><h1>Device check</h1><small>Build ${buildId}</small><output>Keep this tab open while the test runs…</output>
 <small>Temporary sample data only. This sends the test outcome and browser version to your computer on this network.</small>
 <script src="${path}/test.js"></script><script>
 (async()=>{
 const out=document.querySelector('output')
 try{
 const observed={};const data=await Promise.race([Device.check(observed).then(checks=>({checks})),new Promise((_,reject)=>setTimeout(()=>reject(Error('timeout')),60000))]).catch(e=>({failed:String(e.message).slice(0,90)}))
 const r=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...data,observed,buildId:"${buildId}"})})
 if(!r.ok)throw Error()
 out.textContent=data.failed?'Result sent. Failed at '+data.failed+'. Keep this tab available for a retry.':'All '+data.checks.length+' checks passed. You can close this tab.'
 }catch(e){out.textContent='Could not submit this result. Reload the page to retry.'}
 })()</script></html>`
  const passed = new Set()
  const server = createServer(async (req, res) => {
    if (req.headers.host !== host + ':' + server.address()?.port) return res.writeHead(404).end()
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'",
    )
    if (req.method === 'GET' && req.url === path + '/test.js')
      return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(script)
    if (worker && req.method === 'GET' && req.url === path + '/batch-worker.js')
      return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(worker)
    if (req.url !== path) return res.writeHead(404).end()
    if (req.method === 'GET') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(html)
    if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json')
      return res.writeHead(405).end()
    try {
      let text = ''
      for await (const chunk of req) {
        text += chunk
        if (text.length > 1000) throw Error()
      }
      const { checks, failed, observed, buildId: tested } = JSON.parse(text)
      if (tested !== buildId) throw Error('Stale test page')
      if (!failed && !complete({ checks, observed })) throw Error('Incomplete probe')
      if (observed && Object.values(observed).some((v) => typeof v !== 'string' || v.length > 100))
        throw Error()
      if (failed && (typeof failed !== 'string' || failed.length > 90)) throw Error()
      const client =
        (req.headers['user-agent'] ?? '').match(
          /Android|iPhone|iPad|Chrome\/[\d.]+|Version\/[\d.]+|Safari\/[\d.]+|Firefox\/[\d.]+|CriOS\/[\d.]+|FxiOS\/[\d.]+/g,
        ) ?? []
      const device = client.includes('Android')
        ? 'android'
        : client.includes('iPhone') || client.includes('iPad')
          ? 'ios'
          : 'other'
      const report = {
        inputs,
        buildId,
        receivedAt: new Date().toISOString(),
        client,
        observed,
        checks: failed ? undefined : checks,
        failed,
      }
      console.log(JSON.stringify(report))
      if (device !== 'other') {
        save(prefix + '-device-' + device + (failed ? '-failed' : ''), report)
        if (!failed) passed.add(device)
      }
      res.end('ok')
      if (passed.size === 2) server.close()
    } catch {
      res.writeHead(400).end()
    }
  })
  server.listen(Number(process.env.QUARKSTORE_TEST_PORT || 0), host, async () => {
    const url = 'http://' + host + ':' + server.address().port + path
    const png = resolve('artifacts/' + prefix + (host === '127.0.0.1' ? '-qr-loopback.png' : '-qr.png'))
    try {
      await qr.toFile(png, url, { margin: 4, scale: 10, errorCorrectionLevel: 'M' })
      console.log(url)
      console.log(
        'Scan',
        png,
        'on the same Wi-Fi. Expires by',
        new Date(Date.now() + runMs).toLocaleTimeString(),
      )
    } catch (err) {
      server.close()
      throw err
    }
  })
  setTimeout(() => server.close(), runMs).unref()
}
