import { test, expect } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'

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

test('readers can choose a storage model and find a matching example', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 820 })
  await page.goto('./packages.html')
  const cards = page.locator('.storage-choices')
  await expect(cards.getByRole('link')).toHaveCount(3)
  await cards.getByRole('link', { name: /Look up a value/ }).click()
  await expect(page).toHaveURL(/#core$/)
  await cards.getByRole('link', { name: /Find records/ }).click()
  await expect(page.locator('h1')).toHaveText('QuarkStore DB')
  const samples = page.locator('.vp-code-group').first()
  await expect(samples.locator('.blocks .active')).toContainText('table()')
  await samples.locator('label').filter({ hasText: 'TypeScript' }).click()
  await expect(samples.locator('.blocks .active')).toContainText('table<Task>()')
  await page.goto('./migration.html')
  await expect(page.locator('#keep-your-existing-api')).toBeVisible()
  await expect(page.locator('#move-to-quarkstore-db')).toBeVisible()
  await expect(page.getByRole('link', { name: /Try the import/ })).toHaveAttribute(
    'href',
    /\/studio\/migrate\.html$/,
  )
  await page.getByRole('link', { name: '@quarkstore/idb-keyval', exact: true }).click()
  await expect(page).toHaveURL(/packages(?:\.html)?#idb-keyval$/)
  await expect(page.locator('#idb-keyval')).toBeVisible()
})
test('English demo, JSON validation, cache, tabs and real microbenchmark', async ({
  page,
  context,
}) => {
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.goto('./')
  await expect(page.locator('.lead h2')).toContainText('IndexedDB')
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
  const { name, version } = JSON.parse(readFileSync('packages/quarkstore/package.json', 'utf8'))
  const filename = `${name}-${version}.tgz`
  const tar = await request.get('./' + filename)
  expect(tar.ok()).toBe(true)
  expect((await tar.body()).readUInt16BE()).toBe(0x1f8b)
  const sha = await request.get('./' + filename + '.sha256')
  expect((await sha.text()).trim()).toBe(
    createHash('sha256')
      .update(await tar.body())
      .digest('hex') +
      '  ' +
      filename,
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
    if (path === './') {
      const { version } = JSON.parse(readFileSync('packages/db/package.json', 'utf8'))
      await expect(page.locator('.chip')).toContainText('v' + version)
      await expect(downloads.first()).toHaveAttribute(
        'href',
        new URL('platform/quarkstore-db-' + version + '.tgz', baseURL).pathname,
      )
    }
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

test('the current upgrade guide links to Sync and the 1.1 index comparison', async ({
  page,
  request,
  baseURL,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('./')
  await page
    .getByRole('link', { name: /What’s new/ })
    .first()
    .click()
  const { version } = JSON.parse(readFileSync('packages/db/package.json', 'utf8'))
  await expect(page).toHaveURL(/\/release-2-0(?:\.html)?$/)
  await expect(page.locator('h1')).toHaveText('QuarkStore ' + version)
  await expect(page.locator('main')).toContainText('@quarkstore/db@' + version)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.getByRole('link', { name: 'Offline operations in the Sync README' }).click()
  await expect(page).toHaveURL(/\/platform\/sync(?:\.html)?#offline-operations$/)
  await expect(page.locator('#offline-operations')).toBeVisible()
  await page.goBack()
  await page.getByRole('link', { name: '1.1.0 upgrade guide' }).click()
  await expect(page).toHaveURL(/\/release-1-1(?:\.html)?$/)
  await expect(page.locator('h1')).toHaveText('QuarkStore 1.1.0')
  const demo = page.getByRole('region', { name: 'Index comparison' })
  await demo.getByRole('button', { name: 'Compare indexes' }).click()
  await expect(demo).toContainText('1 of 2 tasks')
  await expect(demo).toContainText('Requires due')
  await expect(demo).toContainText('2 of 2 tasks')
  await expect(demo).toContainText('No extra fields required')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const guide = page.getByRole('link', { name: 'Try the local conflict demo' })
  await expect(guide).toHaveJSProperty('href', new URL('studio/conflict.html', baseURL).href)
  for (const file of ['llms.txt', 'llms-full.txt']) {
    const text = await (await request.get('./' + file)).text()
    expect(text).toContain('https://jeanribeiro.dev/quarkstore/release-2-0')
    expect(text).toContain(version)
    if (file === 'llms-full.txt') {
      expect(text).toContain('# QuarkStore ' + version)
      expect(text).toContain('https://jeanribeiro.dev/quarkstore/platform/sync#offline-operations')
    }
    expect(text).toContain('https://jeanribeiro.dev/quarkstore/release-1-1')
    expect(text).not.toContain('<IndexComparison')
  }
})

test('links to the sample apps leave the documentation and open them', async ({ page }) => {
  for (const [from, link, title] of [
    ['./', /Open the full playground/, 'Indexed queries'],
    ['./', /board of 5,000 tasks/, 'Live team board'],
    ['./db.html', /React · Kanban/, 'Kanban'],
    ['./migration.html', /import with sample data/, 'Migration rehearsal'],
    ['./release-1-1.html', /local conflict demo/, 'Offline conflicts'],
  ] as const) {
    await page.goto(from)
    await page.getByRole('link', { name: link }).click()
    await expect(page.locator('h1')).toHaveText(title)
    await expect(page.locator('#error')).toBeEmpty()
  }
})

test('all public pages use English and canonical project URLs', async ({ page }) => {
  for (const slug of [
    '',
    'api',
    'guide',
    'examples',
    'migration',
    'benchmarks',
    'lab',
    'packages',
    'databases',
    'answers',
    'release-2-0',
    'release-1-1',
    'agents',
    'db',
    'db-benchmarks',
    ...['db', 'reactive', 'react', 'vue', 'svelte', 'sync', 'wasm', 'devtools'].map(
      (id) => 'platform/' + id,
    ),
  ]) {
    await page.goto(slug ? './' + slug + '.html' : './')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-US')
    await expect(page.locator('meta[name=description]')).toHaveAttribute('content', /.{45,}/)
    const graph = JSON.parse(
      (await page.locator('script[type="application/ld+json"]').textContent()) || '{}',
    )['@graph']
    expect(graph[1].url).toBe('https://jeanribeiro.dev/quarkstore/' + slug)
    await expect(page.locator('link[rel=canonical]')).toHaveAttribute(
      'href',
      'https://jeanribeiro.dev/quarkstore/' + slug,
    )
    await expect(
      page.locator('a[href*="/pt/"], [lang^="pt"], .VPNavBarTranslations, .VPNavScreenTranslations'),
    ).toHaveCount(0)
  }
})

test('package guide distinguishes the five storage APIs and their defaults', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 })
  await page.goto('./guide.html')
  await page.locator('main').getByRole('link', { name: 'Choose a package' }).click()
  await expect(page.getByRole('heading', { name: 'Choose a package', level: 1 })).toBeVisible()
  const table = page.locator('main table').first()
  await expect(table.locator('tbody tr')).toHaveCount(5)
  for (const [label, id, db] of [
    ['Core', 'core', 'quarkstore'],
    ['localForage', 'localforage', 'localforage'],
    ['idb-keyval', 'idb-keyval', 'keyval-store'],
    ['idb', 'idb', 'Caller-defined'],
    ['Dexie', 'dexie', 'Versioned'],
  ]) {
    await expect(
      table.locator('tr').filter({ has: page.getByText('@quarkstore/' + id, { exact: true }) }),
    ).toContainText(db)
    await page
      .locator('.vp-code-group .tabs label')
      .filter({ hasText: new RegExp('^' + label + '$') })
      .click()
    const { name } = JSON.parse(readFileSync('packages/' + id + '/package.json', 'utf8'))
    await expect(page.locator('.vp-code-group .blocks .active')).toContainText(`npm install ${name}`)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('application evidence matches raw samples, including the slower scenarios', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 })
  await page.goto('./packages.html#application-results')
  const section = page.getByTestId('applications')
  const select = section.getByLabel('Application comparison')
  const workloads = section.locator('.workload')
  for (const [key, engine, length] of [
    ['downstream-linux', 'firefox', 5],
    ['jupyterlite-linux', 'chromium', 3],
    ['jupyterlite-repeat-linux', 'chromium', 3],
    ['downstream-chromium-repeat-linux', 'chromium', 5],
    ['applications', 'webkit', 5],
    ['jupyterlite', 'firefox', 3],
    ['repeat', 'chromium', 5],
  ] as const) {
    await expect(workloads.first()).toBeVisible()
    await select.selectOption(key)
    await section.getByLabel('Application engine').selectOption(engine)
    await expect(workloads).toHaveCount(length)
    const href = await section.getByRole('link', { name: 'Download samples' }).getAttribute('href')
    expect(href).toBe(
      new URL((key.endsWith('-linux') ? './dec15/' : './scoped/') + key + '.json', page.url()).pathname,
    )
    const data = await (await page.request.get(new URL(href!, page.url()).href)).json()
    const row = data.engines ? data.engines[engine].restore : data.results[engine].results.settingsSave
    for (const metric of ['p50', 'p95']) {
      await section.getByLabel('Application percentile').selectOption(metric)
      await expect(workloads.first().locator('b').nth(1)).toHaveText(row[metric][1].toFixed(1))
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
})

test('database previews show paired samples, versions and rollback evidence', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 })
  await page.goto('./databases.html#application-measurements')
  const panel = page.getByTestId('database-results')
  const file = panel.getByLabel('Database workload')
  for (const [name, rows] of [
    ['idb-apps', 6],
    ['idb-apps-legacy', 6],
    ['idb-apps-firefox', 6],
    ['idb-apps-firefox-snapshot', 1],
    ['dexie-apps', 5],
    ['dexie-apps-legacy', 5],
    ['dexie-apps-chromium', 5],
    ['dexie-apps-firefox', 5],
    ['tldraw-editor', 3],
    ['vue-todo', 2],
    ['vue-todo-legacy', 2],
    ['idb-apps-firefox-repeat', 6],
    ['vue-todo-firefox-repeat', 2],
    ['vue-todo-webkit-repeat', 2],
    ['dexie-apps-firefox-repeat', 5],
  ] as const) {
    await file.selectOption(name)
    const link = panel.getByRole('link', { name: 'Raw JSON' })
    const target = new URL('./scoped/' + name + '.json', page.url())
    await expect(link).toHaveAttribute('href', target.pathname)
    await expect(panel.locator('.trial')).toHaveCount(rows)
    const data = await (await page.request.get(target.href)).json()
    const engine =
      name.endsWith('apps') || name.includes('-webkit')
        ? 'webkit'
        : name.includes('-firefox')
          ? 'firefox'
          : 'chromium'
    await panel.getByLabel('Browser engine').selectOption(engine)
    const source = data.engines?.[engine] ?? data
    const row = source.results[Object.keys(source.results)[0]]
    await panel.getByLabel('Percentile').selectOption('p95')
    await expect(panel.locator('.trial').first().locator('b').nth(1)).toHaveText(
      row.p95[1].toFixed(1) + ' ms',
    )
    const pairs: number[][] = row.samples ?? row.pairs
    const changes = pairs.map(([a, b]) => b - a).sort((a, b) => a - b)
    const median = changes[Math.ceil(changes.length / 2) - 1]
    const sign = median > 0 ? '+' : ''
    await expect(panel.locator('.trial').first().locator('small')).toHaveText(
      `Median paired change ${sign}${median.toFixed(2)} ms · ${changes.filter((t) => t === 0).length} tied · ${changes.filter((t) => t > 0).length} slower`,
    )
    if (name === 'tldraw-editor') expect(data.rollback).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
})

test('the physical device table links to both reports under the configured base', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 })
  await page.goto('./')
  await page.getByRole('link', { name: 'View iPhone and Android results' }).click()
  await expect(page).toHaveURL(/databases#physical-device-checks$/)
  await expect(page.locator('#physical-device-checks')).toBeVisible()
  for (const [device, label, browser] of [
    ['ios', 'iPhone', 'Safari 16.6.2'],
    ['android', 'Android', 'Chrome 158'],
  ]) {
    const card = page.locator('.phone-results article').filter({ hasText: browser })
    await expect(card).toContainText('32/32 passed')
    const file = new URL('./dec15/alpha6-' + device + '.json', page.url())
    const reportLink = card.getByRole('link', { name: 'Download ' + label + ' report (JSON)' })
    await expect(reportLink).toHaveAttribute('href', file.pathname)
    const phone = await (await page.request.get(file.href)).json()
    expect(phone.client).toContain(label)
    expect(phone.buildId).toBe('703205d03e4fa1df')
    expect(phone.checks).toHaveLength(32)
    expect(phone.checks).toEqual(expect.arrayContaining(['kv-compact', 'kv-worker']))
    expect(phone.observed).toMatchObject({
      compact: 'pass',
      worker: 'ConstraintError',
      nativeBlobs: 'true',
    })
    const current = page.getByRole('link', { name: 'Alpha.5 ' + label + ' report' })
    const url = new URL('./dec15/' + device + '.json', page.url())
    await expect(current).toHaveAttribute('href', url.pathname)
    const data = await (await page.request.get(url.href)).json()
    expect(data.client).toContain(label)
    expect(data.buildId).toBe('138ee06f3e329990')
    expect(data.checks).toHaveLength(30)
    expect(data.observed.nativeBlobs).toBe('true')
    expect(data.checks).toContain('kv-settled')
    expect(data.checks).toContain('unicode-import')
    const link = page.getByRole('link', { name: label + ' JSON' })
    const row = page.getByRole('row').filter({ has: link })
    await expect(row).toContainText(browser)
    const target = new URL('./scoped/all-device-' + device + '.json', page.url())
    await expect(link).toHaveAttribute('href', target.pathname)
    const report = await (await page.request.get(target.href)).json()
    expect(report.client).toContain(label)
    expect(report.checks).toHaveLength(25)
    expect(report.checks).toContain('max-connections')
    expect(report.checks).toContain('kv-upgrade')
    expect(Object.keys(report.inputs).sort()).toEqual([
      'core',
      'dexie',
      'idb',
      'idb-keyval',
      'localforage',
    ])
    await expect(row).toContainText(report.checks.length + '/25')
    for (const path of ['raw', 'commit', 'idb', 'qs']) {
      expect(report.observed[path]).toBe('000|000|000')
    }
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('file comparisons expose each integration, percentile and trial', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 })
  await page.goto('./packages.html#excalidraw-file-batches')
  const study = page.getByTestId('file-study')
  await expect(study.locator('section')).toHaveCount(2)
  for (const [platform, engine] of [
    ['linux', 'firefox'],
    ['windows', 'chrome'],
  ]) {
    await study.getByLabel('File test platform').selectOption(platform)
    await study.getByLabel('File test browser').selectOption(engine)
    const file = new URL('./dec15/excalidraw-batch-' + platform + '.json', page.url())
    await expect(study.getByRole('link', { name: 'Download raw samples' })).toHaveAttribute(
      'href',
      file.pathname,
    )
    const raw = (await (await page.request.get(file.href)).json()).engines[engine]
    for (const [metric, q] of [
      ['p50', 0.5],
      ['p95', 0.95],
    ] as const) {
      await study.getByLabel('File test percentile').selectOption(metric)
      for (const [index, record] of raw.stats.entries()) {
        expect(record.samples).toHaveLength(40)
        const expected = [0, 1, 2, 3].map(
          (i) =>
            record.samples
              .map((a: number[]) => a[i])
              .sort((a: number, b: number) => a - b)
              [Math.ceil(40 * q) - 1].toFixed(1) + ' ms',
        )
        await expect(study.locator('section').nth(index).locator('b')).toHaveText(expected)
      }
    }
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('query demo reads the selected index and exposes agent resources', async ({ page, request }) => {
  await page.goto('./')
  const result = page.getByTestId('query-results')
  await page.getByRole('button', { name: 'Run query' }).click()
  await expect(result).toContainText('2 rows · index on status')
  await page.getByRole('button', { name: 'done', exact: true }).click()
  await page.getByRole('button', { name: 'Run query' }).click()
  await expect(result).toContainText('1 row · index on status')
  await expect(result).not.toContainText('Test offline mode')
  await result.locator('summary').click()
  await expect(result.locator('pre')).toContainText('done')
  for (const name of ['llms.txt', 'llms-full.txt']) {
    const response = await request.get('./' + name)
    expect(await response.text()).toContain('@quarkstore/db')
  }
  const catalog = await (await request.get('./platform/packages.json')).json()
  expect(catalog).toHaveLength(14)
  expect(new Set(catalog.map((p: { archive: string }) => p.archive)).size).toBe(14)
  const versions = new Map(
    readdirSync('packages').map((id) => {
      const pkg = JSON.parse(readFileSync('packages/' + id + '/package.json', 'utf8'))
      return [pkg.name, pkg.version] as const
    }),
  )
  expect(catalog.map((p: { name: string }) => p.name).sort()).toEqual([...versions.keys()].sort())
  for (const p of catalog) {
    expect(p.version).toBe(versions.get(p.name))
    expect(p.archive.endsWith('-' + p.version + '.tgz')).toBe(true)
    const archive = await request.get('./platform/' + p.archive.split('/').pop())
    expect(
      'sha512-' +
        createHash('sha512')
          .update(await archive.body())
          .digest('base64'),
    ).toBe(p.integrity)
    expect(
      createHash('sha256')
        .update(await archive.body())
        .digest('hex'),
    ).toBe(p.sha256)
  }
})
