import { spawn } from 'node:child_process'
import { chromium } from 'playwright'
import { once } from 'node:events'
import { strict as assert } from 'node:assert'
const proc = spawn(process.execPath, ['scripts/examples.mjs', '--serve'], {
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'inherit'],
  env: { ...process.env, QUARKSTORE_DEMO_DB: ':memory:' },
})
// A previous cycle can still show "ready · 0 pending" when an edit starts.
// Correlate each transition with the server receipt for that exact title.
async function acknowledged(page, title, edit) {
  const [response] = await Promise.all([
    page.waitForResponse(
      (r) =>
        new URL(r.url()).searchParams.get('action') === 'push' &&
        r
          .request()
          .postDataJSON()
          .operations.some((op) => op.value?.title === title),
    ),
    edit(),
  ])
  assert.equal(response.status(), 200)
  const { results } = await response.json()
  assert(
    results.some((r) => !r.conflict && r.remote.value?.title === title),
    'Missing write receipt',
  )
  await page.getByText(/ready · 0 pending/).waitFor()
}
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
  await acknowledged(a, 'Shared', () => a.getByText('Add task').click())
  await b.getByLabel('Task title').waitFor()
  await b.getByText('Disconnect').click()
  const edit = async (page, title) => {
    const input = page.getByLabel('Task title')
    await input.fill(title)
    await input.blur()
  }
  await acknowledged(a, 'Remote change', async () => {
    await edit(a, 'Remote change')
    await a.getByText('Sync now').click()
  })
  await edit(b, 'Local change')
  await b.getByText('Reconnect').click()
  // The rejected offline push and its resolution carry the same title.
  await b.getByText('Local · Local change').waitFor()
  // Delay the resolution on the wire to exercise the stale-ready window.
  await b.route('**/api/v1?*', async (route) => {
    if (new URL(route.request().url()).searchParams.get('action') === 'push')
      await new Promise((resolve) => setTimeout(resolve, 120))
    await route.continue()
  })
  await acknowledged(b, 'Local change', () => b.getByText('Local · Local change').click())
  await b.getByText('Local · Local change').waitFor({ state: 'hidden' })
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
