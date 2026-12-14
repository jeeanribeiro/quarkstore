import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { build } from 'esbuild'
import { isIPv4 } from 'node:net'
const host = process.argv[2] ?? '127.0.0.1'
if (!isIPv4(host) || !/^(127\.0\.0\.1$|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host))
  throw Error('Expected a private IPv4 address')
const version = JSON.parse(readFileSync('packages/quarkstore/package.json')).version
const code = (
  await build({
    stdin: {
      contents: `
import * as core from "quarkstore-idb"
import * as sync from "quarkstore-idb/sync"
import {deviceCheck} from "./lab/device-check.js"
async function start(){
 const out=document.querySelector("output")
 try{
    const data=await deviceCheck(core,sync)
    const response=await fetch(location.pathname,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)})
    if(!response.ok)throw Error("entrega")
    out.textContent="Passou nos "+data.checks.length+" testes. Pode fechar esta aba."
 }catch(e){out.textContent="Falha em "+e.message; await fetch(location.pathname,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({failed:String(e.message).slice(0,120)})}).catch(()=>{})}
}
start()`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    format: 'iife',
    target: 'es2020',
    minify: true,
    write: false,
  })
).outputFiles[0].text
const path = '/' + randomBytes(12).toString('base64url')
const html = `<!doctype html><html lang=pt-BR><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1"><title>QuarkStore</title><style>body{background:#0a111b;color:#f3f7ff;font:18px/1.55 system-ui;margin:12vh auto;padding:0 26px;max-width:520px}h1{letter-spacing:-1.2px;color:#6bf4bb}small{color:#acbedd}output{display:block;margin:2em 0}</style><small>QuarkStore · ${version}</small><h1>Teste de armazenamento</h1><output>Aguarde com esta aba aberta…</output><small>Usamos apenas dados de teste em um banco temporário. O resultado volta ao computador pela rede local.</small><script>${code}</script></html>`
const server = createServer(async (req, res) => {
  const address = server.address()
  if (!address) return res.writeHead(410).end()
  if (req.url !== path || req.headers.host !== address.address + ':' + address.port) {
    res.writeHead(404).end()
    return
  }
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
  )
  if (req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' }).end(html)
    return
  }
  if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json') {
    res.writeHead(405).end()
    return
  }
  try {
    let body = ''
    for await (const chunk of req) {
      body += chunk
      if (body.length > 1024) throw Error()
    }
    // Another socket may have finished its report while this body was arriving.
    if (!server.listening) return res.writeHead(410).end()
    const { checks, ms, failed } = JSON.parse(body)
    if (
      !failed &&
      (!Number.isFinite(ms) ||
        checks?.join(',') !== 'sparse,binary,rollback,isolation,counter,sync-close,reopen')
    )
      throw Error()
    const client = (req.headers['user-agent'] ?? '').match(
      /Android|iPhone|iPad|Chrome\/[\d.]+|Version\/[\d.]+|Safari\/[\d.]+|Firefox\/[\d.]+/g,
    )
    console.log(JSON.stringify({ version, client, checks, ms, failed }))
    res.end('ok')
    server.close()
  } catch {
    res.writeHead(400).end()
  }
})
server.listen(0, host, () => console.log('http://' + host + ':' + server.address().port + path))
setTimeout(() => server.close(), 20 * 60 * 1000).unref()
