import { test, expect } from '@playwright/test'
test('indexed playground and redacted inspector', async ({ page }) => {
  await page.goto('./studio/vanilla.html')
  await expect(page.locator('#list article')).toHaveCount(5)
  await expect(page.locator('pre')).toContainText('status+updated')
  await page.getByRole('button', { name: 'Open inspector' }).click()
  const inspector = page.getByRole('complementary')
  await expect(inspector).toContainText('Content hidden')
  await inspector.getByRole('button', { name: 'Reveal records' }).click()
  await expect(inspector).toContainText('Sketch the board')
  await page.keyboard.press('Escape')
  await expect(inspector).toHaveCount(0)
  await page.locator('select').selectOption('Doing')
  await expect(page.locator('article')).toHaveCount(3)
})
test('React Strict Mode board handles live paging and offline changes', async ({ page, context }) => {
  await page.goto('./studio/react.html')
  await page.getByText('Load more').click()
  await expect(page.locator('section').first().locator('article')).toHaveCount(5)
  await context.setOffline(true)
  await page.getByPlaceholder('New task').fill('Offline card')
  await page.getByText('Add task').click()
  await expect(page.locator('article input').first()).toHaveValue('Offline card')
  await page.getByPlaceholder('Filter visible tasks').fill('Offline card')
  await page.getByText('Move to Doing').click()
  await expect(page.locator('section').nth(1).locator('article input')).toHaveValue('Offline card')
  await context.setOffline(false)
  await page.reload()
  await expect(page.locator('section').nth(1).locator('article input').first()).toHaveValue(
    'Offline card',
  )
})
test('the team board keeps names, comments and totals up to date in two tabs', async ({
  page,
  context,
}) => {
  await page.goto('./studio/team.html')
  const first = page.locator('article').first(),
    open = page.getByRole('button', { name: /^Open · / })
  // The first visit writes 5,000 tasks and 10,000 comments.
  await expect(open).toContainText('1,667 tasks · 6,665 h', { timeout: 30000 })
  await expect(first).toContainText('Review the report #49981 h · 2 comments')
  await first.getByRole('button', { name: 'Add 1 h' }).click()
  await expect(first).toContainText('2 h · 2 comments')
  await expect(open).toContainText('6,666 h')
  await first.getByRole('button', { name: 'Comment' }).click()
  await expect(first).toContainText('3 comments · Looks good.')
  await expect(page.locator('output')).toContainText(/after [\d.]+ ms/)
  // One person owns several of the visible tasks.
  await first.getByLabel('Owner').fill('Zoe')
  await first.getByLabel('Owner').blur()
  const owners = (tab: typeof page) =>
    tab.getByLabel('Owner').evaluateAll((all) => all.map((e) => (e as HTMLInputElement).value))
  await expect.poll(async () => (await owners(page)).filter((name) => name === 'Zoe').length).toBe(3)
  const second = await context.newPage()
  await second.goto('./studio/team.html')
  await expect(second.locator('article').first()).toContainText('2 h · 3 comments · Looks good.')
  expect(await owners(second)).toEqual(await owners(page))
  await second.getByRole('button', { name: 'Move to Doing' }).first().click()
  for (const tab of [page, second]) {
    await expect(tab.locator('article').first()).toContainText('#4995')
    await expect(tab.locator('article')).toHaveCount(20)
    await expect(tab.getByRole('button', { name: /^Open · / })).toContainText('1,666 tasks · 6,664 h')
    await expect(tab.getByRole('button', { name: /^Doing · / })).toContainText('1,668 tasks · 6,668 h')
  }
  // The search covers every title, not only those on the page.
  await page.getByPlaceholder('Search all titles').fill('#12')
  await expect(first).toContainText('Ship the onboarding #1299')
  await expect(page.locator('article')).toHaveCount(20)
})
test('Vue watches indexed search and restores compressed files', async ({ page }) => {
  await page.goto('./studio/vue.html')
  const buffer = Buffer.alloc(32000, 65)
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'Report.txt', mimeType: 'text/plain', buffer })
  await expect(page.locator('article')).toContainText('Report.txt')
  await page.getByPlaceholder('Search filenames').fill('zz')
  await expect(page.locator('article')).toHaveCount(0)
  await page.getByPlaceholder('Search filenames').fill('Re')
  const download = page.waitForEvent('download')
  await page.getByText('Download').click()
  const { readFile } = await import('node:fs/promises')
  expect(await readFile(await (await download).path())).toEqual(buffer)
  await page.getByText('Remove').click()
  await expect(page.locator('article')).toHaveCount(0)
})
test('Svelte store reflects a change from another page', async ({ page, context }) => {
  await page.goto('./studio/svelte.html')
  const second = await context.newPage()
  await second.goto('./studio/svelte.html')
  await expect(second.getByPlaceholder('New task')).toBeVisible()
  await page.getByPlaceholder('New task').fill('Across tabs')
  await page.getByText('Add task').click()
  // Shown here once it is stored. A slow disk must not count against the other page.
  await expect(page.getByLabel('Task title')).toHaveValue('Across tabs')
  await expect(second.getByLabel('Task title')).toHaveValue('Across tabs')
  await second.getByText('Delete').click()
  await expect(page.locator('article')).toHaveCount(0)
})
test('migration rehearsal and explicit offline simulation', async ({ page }) => {
  await page.goto('./studio/migrate.html')
  await page.getByText('Dry run').click()
  await expect(page.locator('pre')).toContainText('Preview')
  await page.getByRole('button', { name: 'Import' }).click()
  await expect(page.locator('pre')).toContainText('Verified')
  await page.goto('./studio/conflict.html')
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await expect(page.locator('pre')).toContainText('Conflict in title')
  await page.getByText('Keep laptop').click()
  await expect(page.getByLabel('Phone title')).toHaveValue('Release on Tuesday')
})

test('platform downloads and filters have separate browser and worker trials', async ({
  page,
  request,
}) => {
  await page.goto('./db.html')
  await expect(page.locator('.file a[download]')).toHaveCount(16)
  for (const { archive, sha } of await (await request.get('./platform/manifest.json')).json()) {
    const bytes = await (await request.get('./platform/' + archive)).body()
    const { createHash } = await import('node:crypto')
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(sha)
  }
  await page.goto('./db-benchmarks.html')
  const select = (name: string) => page.getByRole('combobox', { name, exact: true })
  const rows = page.locator('.scroll tbody tr')
  await expect(rows.first()).toContainText('worker')
  await select('Browser').selectOption('firefox')
  await expect(rows.first()).toContainText('firefox')
  await select('Context').selectOption('page')
  const raw = rows.first().locator('a')
  await expect(raw).toHaveAttribute('href', /v2-rc1-firefox-100\.json$/)
  await select('Dataset').selectOption('stable-summary')
  await expect(raw).toHaveAttribute('href', /v1-firefox-100\.json$/)
  await select('Dataset').selectOption('related-summary')
  await select('Baseline').selectOption('dexieCards')
  await expect(rows.first()).toContainText('cards first')
  await expect(raw).toHaveAttribute('href', /v2-rc1-related-firefox-40\.json$/)
  await select('Dataset').selectOption('summary')
  await select('Browser').selectOption('firefox')
  await select('Baseline').selectOption('tanstack')
  await expect(rows.first()).toContainText('insert50')
  await select('Bundler').selectOption('rollup')
  await expect(page.locator('.db-lab table').first()).toContainText('DB + live')
})

test('the board opens storage while the view module is still in flight', async ({ page }) => {
  await page.addInitScript(() => {
    const open = IDBFactory.prototype.open
    IDBFactory.prototype.open = function (name, ...args) {
      const req = open.call(this, name, ...args)
      if (name === 'quark-demo-kanban') {
        req.addEventListener('success', () => {
          document.documentElement.setAttribute('data-db-ready', 'true')
        })
      }
      return req
    }
  })
  let release!: () => void
  const paused = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/studio/react.js', async (route) => {
    await paused
    await route.continue()
  })
  try {
    await page.goto('./studio/react.html', { waitUntil: 'commit' })
    await expect(page.locator('html')).toHaveAttribute('data-db-ready', 'true')
    await expect(page.locator('#app')).toBeEmpty()
  } finally {
    release()
  }
  await expect(page.getByPlaceholder('New task')).toBeVisible()
  await expect(page.locator('article')).toHaveCount(7)
})
