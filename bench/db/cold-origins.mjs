import { createServer } from 'node:http'
import { once } from 'node:events'

// Use a separate storage origin for each trial. No sync routes or tokens on
// these listeners. The pages share the identical probe bundle and schema.
export async function openOrigins(host, path, bytes, count = 8) {
  const servers = []
  const close = () => {
    for (const server of servers) {
      server.close()
      server.closeAllConnections()
    }
  }
  try {
    const urls = []
    for (let i = 0; i < count; i++) {
      const server = createServer((req, res) => {
        if (req.method !== 'GET' || (req.url !== path && req.url !== path + 'probe.js'))
          return res.writeHead(404).end()
        res.setHeader('Cache-Control', 'no-store')
        if (req.url === path)
          return res
            .writeHead(200, { 'Content-Type': 'text/html' })
            .end('<!doctype html><script type=module src=probe.js></script>')
        res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(bytes)
      })
      servers.push(server)
      server.listen(0, host)
      await once(server, 'listening')
      urls.push('http://' + host + ':' + server.address().port + path)
    }
    return { urls, close }
  } catch (e) {
    close()
    throw e
  }
}
