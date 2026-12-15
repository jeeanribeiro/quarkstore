import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve, sep, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('../site/.vitepress/dist/', import.meta.url))
const types = {
  '.svg': 'image/svg+xml',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
  '.tgz': 'application/gzip',
  '.sha256': 'text/plain',
  '.csv': 'text/csv',
}
const port = Number(process.argv[2] ?? 4173)
const base = process.env.QUARKSTORE_BASE || '/'
createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost')
    let path = decodeURIComponent(u.pathname)
    if (!path.startsWith(base)) throw Error()
    path = '/' + path.slice(base.length)
    if (path.endsWith('/')) path += 'index.html'
    if (!extname(path)) path += '.html'
    const file = resolve(root, '.' + path)
    if (!file.startsWith(resolve(root) + sep) || path.includes('\\') || path.includes(':'))
      throw Error()
    const bytes = await readFile(file)
    res.writeHead(200, {
      'Content-Type': types[extname(file)] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-cache',
    })
    res.end(bytes)
  } catch {
    res.writeHead(404)
    res.end('Not found')
  }
}).listen(port, '127.0.0.1', () => console.log('http://127.0.0.1:' + port + base))
