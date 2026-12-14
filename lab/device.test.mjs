import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { createConnection } from 'node:net'
import { createInterface } from 'node:readline'

// Two sockets can still have requests in progress when the first report stops
// the listener. Keep one body pending and pipeline a retry behind it.
test(
  'one report wins and a late request cannot crash the device server',
  { timeout: 15000 },
  async (t) => {
    const child = spawn(process.execPath, ['lab/device.mjs'], { windowsHide: true })
    const exit = once(child, 'exit')
    const lines = createInterface({ input: child.stdout })
    const reports = []
    let errors = ''
    child.stderr.on('data', (chunk) => {
      errors += chunk
    })
    t.after(() => {
      if (child.exitCode === null) child.kill()
    })
    const [first] = await Promise.race([
      once(lines, 'line'),
      exit.then(() => {
        throw Error(errors)
      }),
    ])
    const url = new URL(first)
    lines.on('line', (line) => reports.push(JSON.parse(line)))
    const socket = createConnection(Number(url.port), url.hostname)
    t.after(() => socket.destroy())
    await once(socket, 'connect')
    const duplicate = '{"failed":"duplicate"}'
    socket.write(
      [
        'POST ' + url.pathname + ' HTTP/1.1',
        'Host: ' + url.host,
        'Expect: 100-continue',
        'Content-Type: application/json',
        'Content-Length: ' + duplicate.length,
        '',
        '',
      ].join('\r\n'),
    )
    const [handshake] = await once(socket, 'data')
    assert.match(handshake.toString(), /100 Continue/)
    const result = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"failed":"first"}',
    })
    assert.equal(await result.text(), 'ok')
    let replies = ''
    socket.on('data', (chunk) => {
      replies += chunk
    })
    socket.write(
      duplicate +
        'GET ' +
        url.pathname +
        ' HTTP/1.1\r\nHost: ' +
        url.host +
        '\r\nConnection: close\r\n\r\n',
    )
    const [status] = await exit
    assert.equal(status, 0, errors)
    assert.equal(reports.length, 1)
    assert.equal(reports[0].failed, 'first')
    assert.equal(replies.match(/410 Gone/g)?.length, 2)
  },
)
