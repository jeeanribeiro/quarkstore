import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { chromium } from '@playwright/test'
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { complete, latestReport } from './device-results.mjs'
import { sha, pathFor } from './tools.mjs'

// Use the desktop browser identity. Never overwrite a physical device report.
test('device URL, QR file and build-specific result submission', { timeout: 45000 }, async (t) => {
  const child = spawn(process.execPath, ['bench/advanced/devices.mjs', '127.0.0.1'], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  t.after(() => child.kill())
  const lines = createInterface({ input: child.stdout })
  const [url] = await Promise.race([
    once(lines, 'line'),
    once(child, 'exit').then(() => {
      throw Error('Server exited')
    }),
  ])
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{24}$/)
  assert.equal(readFileSync('artifacts/database-qr-loopback.png').readUInt32BE(0), 0x89504e47)
  assert.equal((await fetch(new URL('/', url))).status, 404)
  assert.equal(
    (
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ failed: 'test', buildId: 'other' }),
      })
    ).status,
    400,
  )
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const page = await browser.newPage()
  const response = page.waitForResponse((r) => r.url() === url && r.request().method() === 'POST')
  const report = new Promise((resolve) =>
    lines.on('line', (v) => {
      if (v.startsWith('{')) resolve(JSON.parse(v))
    }),
  )
  await page.goto(url)
  assert.equal((await response).status(), 200)
  await page.getByText(/All 10 checks passed/).waitFor()
  const data = await report
  for (const name of ['idb', 'dexie'])
    assert.equal(data.inputs[name], sha(readFileSync(pathFor(name, false))))
  assert.equal(data.checks.length, 10)
  assert.equal(complete(data), true)
  assert.equal(complete({ ...data, observed: { ...data.observed, afterReopen: '001' } }), false)
  const temp = mkdtempSync(join(tmpdir(), 'quarkstore-reports-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const load = (buildId = data.buildId, inputs = data.inputs) =>
    latestReport(temp, 'desktop', buildId, inputs)
  assert.equal(load(), undefined)
  writeFileSync(join(temp, 'database-device-desktop.json'), JSON.stringify(data))
  assert.equal(complete(load()), true)
  assert.equal(load('stale'), undefined)
  assert.equal(load(data.buildId, { ...data.inputs, idb: 'different' }), undefined)
  writeFileSync(
    join(temp, 'database-device-desktop-failed.json'),
    JSON.stringify({
      ...data,
      checks: undefined,
      failed: 'abort-visibility',
      receivedAt: new Date(Date.parse(data.receivedAt) + 50).toISOString(),
    }),
  )
  assert.equal(load().failed, 'abort-visibility')
  assert.equal(data.observed.qs, '000|000|000')
  assert.equal(data.observed.raw, data.observed.qs)
})
