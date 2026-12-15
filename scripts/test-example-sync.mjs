import { spawn } from 'node:child_process'
import { chromium } from 'playwright'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
const proc = spawn(process.execPath, ['scripts/examples.mjs', '--serve'], {
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...process.env, QUARKSTORE_DEMO_DB: ':memory:' },
})
let browser
try {
  const ready = await Promise.race([
    once(proc.stdout, 'data').then(([data]) => String(data)),
    once(proc, 'exit').then(() => {
      throw Error('Could not start examples')
    }),
  ])
  const url = new URL('svelte.html', ready.trim()).href
  browser = await chromium.launch()
  const [a, b] = await Promise.all([browser.newPage(), browser.newPage()])
  for (const page of [a, b]) {
    page.on('pageerror', (e) => console.error(e))
    await page.goto(url)
    await page.getByText(/ready · 0 pending/).waitFor()
  }
  await a.getByPlaceholder('New task').fill('Shared')
  await a.getByText('Add task').click()
  await b.getByLabel('Task title').waitFor()
  await b.getByText('Disconnect').click()
  for (const [page, title] of [
    [a, 'Remote change'],
    [b, 'Local change'],
  ]) {
    const input = page.getByLabel('Task title')
    await input.fill(title)
    await input.blur()
  }
  await a.getByText('Sync now').click()
  await a.getByText(/ready · 0 pending/).waitFor()
  await b.getByText('Reconnect').click()
  await b.getByText('Local · Local change').click()
  await b.getByText(/ready · 0 pending/).waitFor()
  await a.getByText('Sync now').click()
  await a.waitForFunction(
    () => document.querySelector('[aria-label="Task title"]').value === 'Local change',
  )
  assert.equal(await b.getByLabel('Task title').inputValue(), 'Local change')
  console.log('Svelte profile conflict and SQLite synchronization passed')
} finally {
  await browser?.close()
  proc.kill()
}
