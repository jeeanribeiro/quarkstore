// Optional networked compatibility checks. Fixtures run in fresh, isolated browser contexts.
// No third-party source is included in QuarkStore archives or in the production site.
import { chromium, firefox, webkit } from '@playwright/test'
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { npm } from './packages.mjs'

const full = process.argv.includes('--full')
const root = resolve('.cache/upstream')
const tools = root + '/node_modules/'
const fixtures = {
  'test.drivers.js': '0c25a51d0a2f6b2c28f63cee6518d7d0ccef3b88cac576d0efae885e94a66ad9',
  'test.config.js': 'fa1ecbda59df5d6abe96ccb1f3afca9445891744505b4149f1b44bf03718dc79',
  'test.customdriver.js': '094daf858cb5380459cf77f7374cf0584f1006e3386dcb3718de7a7128ff06dc',
  'dummyStorageDriver.js': '88cfbff08ff7b36f66868e9438d2155a0ebab8d0e5906061ed8bc99f4bf8f8e1',
  'test.faultydriver.js': '3a16f0da61f0b6b008e9df672461fc29c6b785b51615d976cac4392da2100a66',
  'test.faultydriver.html': '03ee8d97e6a450b9bb7d333c526b2030779408136b3f8548e63a7ebdbda4808d',
  'mocha.js': 'ad5986a2126d0fbacce9b81e8481bef461fe1b5ffb13c949a53ec91fc70f5f82',
  'index.ts': '75be7f3dd70db67a97c0789911d6bad7e59518872430a6d637052d79d463eb5d',
  'test.datatypes.js': '5647613c0e2f3df369c05e8e3e52325cfd8dfc7e7b0419147b69158f0e753f42',
  'test.api.js': '5ba848152b0cee4a04b3f628c3cca533cd80ca4e7b932bf142fbf2f711b7f1de',
  'photo.jpg': 'fd67def5c58fcbc9b97d9c7a270bf38bb2b99b27e3d98381108aa123ca571f6d',
  'photo2.jpg': 'fd0e55f966881f2444685c08437021529584e55b5c7badbdd74a50057719b809',
}
mkdirSync(root, { recursive: true })
mkdirSync('artifacts', { recursive: true })
writeFileSync(root + '/package.json', '{"private":true,"type":"module"}')
npm(
  [
    'install',
    '--no-audit',
    '--no-fund',
    '--ignore-scripts',
    '--workspaces=false',
    'expect.js@0.3.1',
    'chai@5.2.0',
    'conditional-type-checks@1.0.6',
    '@types/mocha@10.0.10',
    '@types/chai@5.2.2',
  ],
  root,
)

for (const [name, expected] of Object.entries(fixtures)) {
  const ref = name === 'index.ts' ? 'jakearchibald/idb-keyval/v6.3.0' : 'localForage/localForage/1.10.0'
  // Only the browser runner is used. Verify the same file distributed by npm.
  const url =
    name === 'mocha.js'
      ? 'https://cdn.jsdelivr.net/npm/mocha@11.8.0/mocha.js'
      : 'https://raw.githubusercontent.com/' + ref + '/test/' + name
  let response
  // The hosts turn away a request now and then.
  for (let attempt = 1; !response?.ok && attempt <= 4; attempt++) {
    if (attempt > 1) await new Promise((resolve) => setTimeout(resolve, attempt * 2000))
    response = await fetch(url, { signal: AbortSignal.timeout(30000) }).catch(() => undefined)
  }
  if (!response?.ok)
    throw Error('Unable to fetch ' + name + ' (' + (response?.status ?? 'no answer') + ')')
  const data = Buffer.from(await response.arrayBuffer())
  if (createHash('sha256').update(data).digest('hex') !== expected)
    throw Error('Unexpected upstream fixture ' + name)
  writeFileSync(root + '/' + name, data)
}

// Only redirect the test import and supply the browser build of Mocha separately.
const keyval = readFileSync(root + '/index.ts', 'utf8')
  .replace("from '../src'", "from '../../packages/idb-keyval/dist/index.js'")
  .replace("import 'mocha/mocha';", '')
// Run the same assertions again with exactly the five compact operations
// redirected. Keep the eight complementary imports on the main package.
const compact = keyval.replace(
  /import \{([^{}]*)\} from '\.\.\/\.\.\/packages\/idb-keyval\/dist\/index\.js';/,
  (_, names) => {
    const list = names
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean)
    const small = ['get', 'set', 'setMany', 'getMany', 'createStore']
    if (list.length !== 13 || small.some((k) => !list.includes(k)))
      throw Error('Unexpected upstream exports')
    return (
      'import {' +
      small.join(',') +
      "} from '../../packages/idb-keyval/dist/compact.js';\n" +
      'import {' +
      list.filter((k) => !small.includes(k)).join(',') +
      "} from '../../packages/idb-keyval/dist/index.js';"
    )
  },
)
if (compact === keyval) throw Error('Missing compact import rewrite')
writeFileSync(root + '/compact.ts', compact)
writeFileSync(root + '/types.ts', keyval)
execFileSync(
  process.execPath,
  [
    resolve('node_modules/typescript/bin/tsc'),
    '--noEmit',
    '--strict',
    '--module',
    'esnext',
    '--moduleResolution',
    'bundler',
    '--types',
    'mocha',
    '--target',
    'ES2020',
    'types.ts',
    'compact.ts',
  ],
  { cwd: root, stdio: 'inherit' },
)
const keyvalTests = await build({
  stdin: { contents: keyval, loader: 'ts', resolveDir: root },
  bundle: true,
  write: false,
  format: 'iife',
})
const compactTests = await build({
  stdin: { contents: compact, loader: 'ts', resolveDir: root },
  bundle: true,
  write: false,
  format: 'iife',
})
const lf = await build({
  entryPoints: ['packages/localforage/dist/index.js'],
  globalName: 'adapter',
  bundle: true,
  write: false,
  format: 'iife',
})

async function run(browser, suite) {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  try {
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== 'http://127.0.0.1:4300') return route.abort()
      if (url.pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><div id="mocha"></div>',
        })
      if (['/test/photo.jpg', '/test/photo2.jpg'].includes(url.pathname))
        return route.fulfill({ path: root + url.pathname.slice(5), contentType: 'image/jpeg' })
      return route.abort()
    })
    await page.goto('http://127.0.0.1:4300/')
    await page.addScriptTag({ path: root + '/mocha.js' })
    await page.evaluate(() => {
      const start = mocha.run.bind(mocha)
      const result = (window.result = { passed: 0, failures: [], pending: 0 })
      mocha.run = () => {
        const runner = start()
        runner.on('pass', () => result.passed++)
        runner.on('fail', (test, error) =>
          result.failures.push({ test: test.fullTitle(), error: String(error) }),
        )
        runner.on('pending', () => result.pending++)
        runner.on('end', () => (result.complete = true))
        return runner
      }
    })
    if (suite === 'compact') {
      await page.addScriptTag({ content: compactTests.outputFiles[0].text })
    } else if (suite === 'keyval') {
      await page.addScriptTag({ content: keyvalTests.outputFiles[0].text })
    } else {
      await page.addScriptTag({ path: tools + 'expect.js/index.js' })
      if (suite === 'customdriver') await page.addScriptTag({ path: root + '/dummyStorageDriver.js' })
      if (suite === 'faultydriver') {
        const setup = readFileSync(root + '/test.faultydriver.html', 'utf8').match(
          /<script>([^]*?faultyIdbOpen[^]*?)<\/script>/,
        )?.[1]
        if (!setup) throw Error('Missing driver fault fixture')
        await page.addScriptTag({ content: setup })
      }
      await page.addScriptTag({
        content: lf.outputFiles[0].text + '\nwindow.localforage = adapter.default; mocha.setup("bdd")',
      })
      await page.addScriptTag({ path: root + '/test.' + suite + '.js' })
      await page.evaluate(() => {
        mocha.run()
      })
    }
    await page.waitForFunction(() => window.result.complete, null, {
      timeout: suite === 'api' ? 420000 : 90000,
    })
    return await page.evaluate(() => window.result)
  } finally {
    await page.close()
  }
}

// Prevent loss of coverage if a driver is no longer detected by upstream.
const minimum = {
  keyval: 34,
  compact: 34,
  datatypes: 60,
  api: 165,
  drivers: 6,
  config: 10,
  customdriver: 15,
  faultydriver: 2,
}
const reports = {}
await Promise.all(
  [chromium, firefox, webkit].map(async (engine) => {
    const browser = await engine.launch()
    try {
      const results = (reports[engine.name()] = {})
      for (const suite of full
        ? ['keyval', 'compact', 'datatypes', 'api', 'drivers', 'config', 'customdriver', 'faultydriver']
        : ['keyval', 'compact', 'datatypes']) {
        const report = (results[suite] = await run(browser, suite))
        console.log(
          engine.name(),
          suite,
          report.passed,
          'passed,',
          report.failures.length,
          'failed,',
          report.pending,
          'pending',
        )
        const expected = suite === 'faultydriver' && engine.name() === 'chromium' ? 4 : minimum[suite]
        if (report.passed < expected || report.failures.length || report.pending) {
          console.error(
            engine.name(),
            suite,
            'expected at least',
            expected,
            'passing checks and no omissions',
          )
          process.exitCode = 1
        }
      }
    } finally {
      await browser.close()
    }
  }),
)
const out = 'artifacts/upstream' + (full ? '-full' : '') + '.json'
writeFileSync(out, JSON.stringify(reports, null, 2) + '\n')
console.log('Results in ' + out)
