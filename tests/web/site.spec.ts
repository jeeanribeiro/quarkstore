import { test, expect } from '@playwright/test'
import { createHash } from 'node:crypto'
test('the performance lab shows all three engines and switches between JSON and binary', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto('./lab.html')
  await expect(page.getByTestId('lab-core').locator('tbody tr')).toHaveCount(9)
  await expect(page.getByTestId('lab-core').getByText('RC4', { exact: true })).toBeVisible()
  await expect(page.getByTestId('lab-core')).toContainText('setManyRepeated')
  await page.getByTestId('lab-database').selectOption({ index: 1 })
  await expect(page.getByTestId('lab-core')).toContainText('getOpaqueFirst')
  await expect(page.getByTestId('lab-core').locator('tbody tr')).toHaveCount(8)
  await expect(page.locator('.vp-doc')).not.toHaveCSS('background-color', 'rgb(88, 237, 198)')
  await expect(page.getByTestId('lab-core').locator('tbody td').first()).not.toHaveCSS(
    'color',
    'rgb(7, 41, 31)',
  )
  for (const engine of ['chromium', 'firefox', 'webkit']) {
    await page.getByTestId('lab-engine').selectOption(engine)
    await expect(page.getByTestId('lab-core').locator('tbody tr')).toHaveCount(
      engine === 'webkit' ? 9 : 8,
    )
    await page.getByTestId('lab-kind').selectOption('catalog')
    await expect(page.getByTestId('lab-bars').locator('.bar')).toHaveCount(6)
    await page.getByTestId('lab-size').selectOption('1000')
    await page.getByTestId('lab-kind').selectOption('binary')
    await expect(page.getByTestId('lab-bars').locator('.bar')).toHaveCount(4)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
})
test('English demo, JSON validation, cache, tabs and real microbenchmark', async ({
  page,
  context,
}) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.goto('./')
  await expect(page.locator('.lead h2')).toContainText('Tiny footprint')
  await page.getByRole('button', { name: 'set', exact: true }).click()
  await expect(page.locator('.record')).toContainText('midnight')
  await page.getByRole('button', { name: 'get', exact: true }).click()
  await expect(page.locator('output')).toContainText('midnight')
  await page.locator('textarea').fill('invalid')
  await page.getByRole('button', { name: 'set', exact: true }).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await page.getByText('TTL + LRU', { exact: true }).click()
  await page.getByRole('button', { name: 'set', exact: true }).click()
  await expect(page.getByText(/photo-1 ·/)).toBeVisible()
  await page.getByText('Two tabs', { exact: true }).click()
  const popup = context.waitForEvent('page')
  await page.getByText(/Open linked tab/).click()
  const second = await popup
  await expect(second.getByRole('button', { name: /n = 0/ })).toBeEnabled()
  await page.getByRole('button', { name: /n = 0/ }).click()
  await expect(second.getByRole('button', { name: /n = 1/ })).toBeVisible()
  await second.close()
  await page.getByRole('button', { name: 'Benchmark', exact: true }).click()
  await page.locator('.lab select').selectOption('1')
  await page.getByText('Run benchmark', { exact: true }).click()
  await expect(page.locator('table tbody tr')).toHaveCount(6, { timeout: 15000 })
  await expect(page.locator('table tbody')).toContainText('Dexie')
  expect(errors).toEqual([])
})
test('migration scanner flags plugin and generates non-creating probe', async ({ page }) => {
  await page.goto('./migration.html')
  await expect(page.locator('.migrate')).toBeVisible()
  await page.locator('textarea').fill('lf.setItems([])')
  await expect(page.getByRole('alert')).toContainText('Stop')
  await page
    .locator('textarea')
    .fill("const x=lf.createInstance({ name:'news',storeName: 'posts' }); x.getItem('a')")
  for (const box of await page.getByRole('checkbox').all()) await box.check()
  await expect(page.locator('.migrate pre')).toContainText('existingOnly: true')
  await expect(page.locator('.migrate pre')).toContainText('"news"')
})
test('responsive site, archived results and downloadable tarball', async ({ page, request }) => {
  await page.setViewportSize({ width: 375, height: 740 })
  for (const path of ['./', './guide.html', './migration.html', './benchmarks.html']) {
    await page.goto(path)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await expect(page.locator('.bar').first()).toBeVisible()
  const tar = await request.get('./quarkstore-idb-1.0.0-rc.4.tgz')
  expect(tar.ok()).toBe(true)
  expect((await tar.body()).readUInt16BE()).toBe(0x1f8b)
  const sha = await request.get('./quarkstore-idb-1.0.0-rc.4.tgz.sha256')
  expect((await sha.text()).trim()).toBe(
    createHash('sha256')
      .update(await tar.body())
      .digest('hex') + '  quarkstore-idb-1.0.0-rc.4.tgz',
  )
})
test('published downloads and benchmark releases work below the site base', async ({
  page,
  request,
  baseURL,
}) => {
  for (const path of ['./', './guide.html', './lab.html']) {
    await page.goto(path)
    const downloads = page.locator('a[download]')
    await expect(downloads.first()).toBeVisible()
    for (const url of await downloads.evaluateAll((links) =>
      links.map((l) => (l as HTMLAnchorElement).href),
    )) {
      expect(url.startsWith(baseURL!)).toBe(true)
      expect((await request.get(url)).ok(), url).toBe(true)
    }
  }
  await page.goto('./benchmarks.html')
  for (const engine of ['chromium', 'firefox', 'webkit']) {
    await page.getByLabel('Engine').selectOption(engine)
    await expect(page.getByRole('link', { name: /Raw JSON/ })).toHaveAttribute(
      'href',
      new RegExp('/rc4/linux/' + engine + '\\.json$'),
    )
    await expect(page.locator('.bar')).toHaveCount(9)
    await expect(page.locator('.panel').filter({ hasText: 'Raw JSON' })).toContainText(
      '15 measured runs',
    )
  }
  await expect(page.getByLabel('Scenario')).toHaveValue('0')
  await expect(page.getByLabel('Scenario')).toContainText('1000 × text')
  await page.getByLabel('Release', { exact: true }).selectOption('rc4')
  await expect(page.getByRole('link', { name: /Raw JSON/ })).toHaveAttribute(
    'href',
    /\/rc4\/webkit\.json$/,
  )
  await expect(page.getByLabel('Scenario')).toContainText('100 × text')
  await page.getByLabel('Release', { exact: true }).selectOption('rc1')
  await expect(page.getByRole('link', { name: /Raw JSON/ })).toHaveAttribute(
    'href',
    new URL('webkit.json', baseURL).pathname,
  )
  await expect(page.getByLabel('Scenario').locator('option').nth(1)).toBeAttached()
})

test('all public pages use English and canonical project URLs', async ({ page }) => {
  for (const slug of ['', 'api', 'guide', 'examples', 'migration', 'benchmarks', 'lab']) {
    await page.goto(slug ? './' + slug + '.html' : './')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-US')
    await expect(page.locator('link[rel=canonical]')).toHaveAttribute(
      'href',
      'https://jeanribeiro.dev/quarkstore/' + slug,
    )
    await expect(
      page.locator('a[href*="/pt/"], [lang^="pt"], .VPNavBarTranslations, .VPNavScreenTranslations'),
    ).toHaveCount(0)
  }
})
