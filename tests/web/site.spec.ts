import { test, expect } from '@playwright/test'
test('the performance lab shows all three engines and switches between JSON and binary', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 })
  await page.goto('/pt/lab.html')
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
test('PT demo, JSON validation, cache, tabs and real microbenchmark', async ({ page, context }) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.goto('/pt/')
  await expect(page.locator('.lead h2')).toContainText('Núcleo')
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
  await page.getByText('Duas abas', { exact: true }).click()
  const popup = context.waitForEvent('page')
  await page.getByText(/Abrir aba/).click()
  const second = await popup
  await expect(second.getByRole('button', { name: /n = 0/ })).toBeEnabled()
  await page.getByRole('button', { name: /n = 0/ }).click()
  await expect(second.getByRole('button', { name: /n = 1/ })).toBeVisible()
  await second.close()
  await page.getByRole('button', { name: 'Benchmark', exact: true }).click()
  await page.locator('.lab select').selectOption('1')
  await page.getByText('Executar teste', { exact: true }).click()
  await expect(page.locator('table tbody tr')).toHaveCount(5, { timeout: 15000 })
  expect(errors).toEqual([])
})
test('migration scanner flags plugin and generates non-creating probe', async ({ page }) => {
  await page.goto('/migration.html')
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
  for (const path of ['/', '/pt/', '/pt/guide.html', '/pt/benchmarks.html']) {
    await page.goto(path)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await expect(page.locator('.bar').first()).toBeVisible()
  const tar = await request.get('/quarkstore-idb-1.0.0-rc.4.tgz')
  expect(tar.ok()).toBe(true)
  expect((await tar.body()).readUInt16BE()).toBe(0x1f8b)
})
