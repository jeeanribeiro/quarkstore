import { createServer } from 'node:http'
import { randomBytes, createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
export async function createStartup(host, bytes, followup) {
  const local = host === '127.0.0.1'
  const secret = '/' + randomBytes(16).toString('hex') + '/'
  const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
  const session = digest(secret).slice(0, 16)
  const hash = digest(bytes)
  const folder = 'artifacts/top-open-' + session
  mkdirSync(folder, { recursive: true })
  writeFileSync(folder + '/trial.js', bytes)
  const tracked = process.env.TRACKED === '1'
  const extended = tracked && process.env.STARTUP_ROUNDS === '2'
  const count = tracked ? (extended ? 36 : 18) : 16,
    servers = [],
    urls = [],
    runs = new Map()
  const first = process.env.FIRST === 'quark' ? 'quark' : 'native'
  const second = first === 'native' ? 'quark' : 'native'
  // Three providers use all six permutations. Each is first, second and last twice.
  // Allow each provider to pay the initial browser startup cost in a separate run.
  const providers =
    process.env.FIRST === 'tracked' ? ['tracked', 'native', 'quark'] : [first, second, 'tracked']
  const rotation = ['012', '120', '201', '021', '210', '102']
  // Reverse the sequence of triples on pass two to balance time drift.
  const order = tracked
    ? (extended ? [...rotation, ...rotation.slice().reverse()] : rotation)
        .join('')
        .split('')
        .map((i) => providers[i])
    : Array.from({ length: count }, (_, i) => ([0, 3].includes(i % 4) ? first : second))
  const phases = [
    'setup',
    'call',
    'dispatch',
    'schema',
    'commit',
    'success',
    'wrapper',
    'open',
    'reopen',
  ]
  function persist(test) {
    writeFileSync(
      folder + '/' + (local ? 'desktop-' : 'device-') + test.id + '.json',
      JSON.stringify(test, null, 2),
    )
  }
  function handler(step) {
    return async (req, res) => {
      try {
        if (!req.url.startsWith(secret)) throw Error()
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Referrer-Policy', 'no-referrer')
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
        )
        const part = req.url.slice(secret.length)
        if (req.method === 'GET' && part === 'trial.js')
          return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(bytes)
        if (req.method === 'GET' && (step === 0 ? part === '' : /^[a-f0-9]{24}$/.test(part))) {
          const id = step ? part : randomBytes(12).toString('hex')
          if (!step) {
            if (runs.size >= 24) throw Error()
            runs.set(id, { id, hash, session, order, samples: [], hidden: false })
          }
          if (runs.get(id)?.samples.length !== step) throw Error()
          return res.writeHead(200, { 'Content-Type': 'text/html;charset=utf-8' }).end(`<!doctype html>
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <title>QuarkStore · Startup test</title>
        <body data-engine="${order[step]}" data-id="${id}" data-step="${step}" data-total="${count}" style="background:#071421;color:#8df1d1;font:16px system-ui;padding:6vw">
        <strong>QUARKSTORE / STARTUP</strong><h1>Opening ${step + 1} of ${count}</h1>
        <p>Keep this tab visible as it moves between local test pages. Only timings, the browser version and test identifiers go to the local server.</p>
        <pre style="white-space:pre-wrap"></pre><script type=module src=trial.js></script>`)
        }
        if (req.method !== 'POST' || part !== 'sample') throw Error()
        let text = ''
        for await (const chunk of req) {
          text += chunk
          if (text.length > 4096) throw Error()
        }
        const { id, step: index, result, hidden, ua } = JSON.parse(text)
        const test = runs.get(id)
        if (
          !test ||
          test.samples.length !== step ||
          step !== index ||
          result.engine !== order[step] ||
          typeof hidden !== 'boolean' ||
          typeof ua !== 'string' ||
          (step && test.ua !== ua)
        )
          throw Error()
        for (const field of phases)
          if (!Number.isFinite(result[field]) || result[field] < 0) throw Error()
        test.ua = ua
        test.hidden ||= hidden
        test.samples.push({ step, ...result, hidden })
        persist(test)
        console.log(id, step + 1, order[step], result.open)
        res.setHeader('Content-Type', 'application/json')
        if (step + 1 < count) return res.end(JSON.stringify({ next: urls[step + 1] + id }))
        if (followup) return res.end(JSON.stringify({ next: followup + '#' + id }))
        const mean = (engine) => {
          const list = test.samples.filter((s) => s.engine === engine)
          return list.reduce((n, s) => n + s.open, 0) / list.length
        }
        return res.end(
          JSON.stringify({
            native: mean('native'),
            quark: mean('quark'),
            tracked: tracked ? mean('tracked') : undefined,
            hidden: test.hidden,
          }),
        )
      } catch {
        res.writeHead(400).end()
      }
    }
  }
  function close() {
    for (const s of servers) {
      s.close()
      s.closeAllConnections()
    }
  }
  try {
    for (let i = 0; i < count; i++) {
      const server = createServer(handler(i))
      servers.push(server)
      server.listen(0, host)
      await once(server, 'listening')
      urls.push('http://' + host + ':' + server.address().port + secret)
    }
    return { url: urls[0], runs, folder, hash, order, count, close }
  } catch (error) {
    close()
    throw error
  }
}
