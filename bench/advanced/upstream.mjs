import ts from 'typescript'
import { exportImport } from './extension.mjs'
import { execFileSync } from 'node:child_process'
import { cpSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { build } from 'esbuild'
import { home, fixtures, args, targets, engines, run, checkout, pathFor, sha, save } from './tools.mjs'

const matrix = args.includes('--matrix')
const addon = args.includes('--export-import')
const workerMode = args.includes('--worker')
if (workerMode && !addon) throw Error('Use --worker with --export-import')
const complete = args.includes('--complete-io')
const profile = args.includes('--profile')
const buffered = args.includes('--buffered')
const portable = args.includes('--portable')
if ((portable && !buffered) || (buffered && !addon))
  throw Error('Use --export-import --buffered [--portable]')
if (profile && !addon) throw Error('Use --profile with --export-import')
const extended = args.includes('--extended-io')
if (complete && (!profile || extended || workerMode))
  throw Error('Use --complete-io with --profile on the main thread')
if (extended && !profile) throw Error('Use --extended-io only with --export-import --profile')
const paired = args.includes('--paired')
if (paired && !matrix) throw Error('Use --paired with --matrix')
if (addon && (matrix || targets.length !== 1 || targets[0] !== 'dexie'))
  throw Error('Use --export-import with the dexie target only')
if (matrix && (targets.length !== 1 || targets[0] !== 'dexie'))
  throw Error('Use --matrix with the dexie target only')

function types(id, source, entry) {
  const base = home + '/.cache/' + id
  const idb = id === 'idb'
  const test = idb ? 'test' : 'test/typings-test'
  cpSync(source + '/' + test, base + '/' + test, { recursive: true })
  const dest = base + (idb ? '/src' : '/dist')
  mkdirSync(dest, { recursive: true })
  cpSync(dirname(entry) + (idb ? '' : '/dist'), dest, {
    recursive: true,
    filter: (name) => !name.endsWith('.js.map'),
  })
  const tsconfig = {
    compilerOptions: {
      noEmit: true,
      target: 'ES2022',
      module: 'esnext',
      moduleResolution: 'node',
      strict: true,
      esModuleInterop: true,
      types: idb ? ['mocha'] : [],
      lib: ['ESNext', 'DOM'],
    },
    ...(idb ? { include: ['test/*.ts'] } : { files: ['test/typings-test/test-typings.ts'] }),
  }
  writeFileSync(base + '/tsconfig.json', JSON.stringify(tsconfig))
  execFileSync(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', base], {
    stdio: 'inherit',
  })
  console.log('Verified ' + id + ' upstream TypeScript assertions')
}

async function idbSuite(cwd, entry) {
  const bundle = await build({
    stdin: {
      contents:
        "import './test/open';import './test/main';import './test/iterate';import {deleteDatabase} from './test/utils';window.begin=deleteDatabase",
      resolveDir: cwd,
    },
    bundle: true,
    write: false,
    platform: 'browser',
    target: 'es2020',
    nodePaths: [fixtures],
    plugins: [
      {
        name: 'test-imports',
        setup(b) {
          b.onResolve({ filter: /^\.\.\/src(\/.*)?$/ }, () => ({ path: entry }))
          b.onResolve({ filter: /^mocha\/mocha$/ }, () => ({ path: 'mocha', namespace: 'tool' }))
          b.onLoad({ filter: /.*/, namespace: 'tool' }, () => ({ contents: '' }))
        },
      },
    ],
  })
  return {
    files: {},
    async execute(page) {
      await page.addScriptTag({ path: fixtures + '/mocha/mocha.js' })
      await page.evaluate(() => mocha.setup({ ui: 'tdd', timeout: 30000, reporter: function () {} }))
      await page.addScriptTag({ content: bundle.outputFiles[0].text })
      return page.evaluate(async () => {
        await window.begin()
        return new Promise((resolve) => {
          const r = { passed: 0, failed: 0, skipped: 0, failures: [] }
          mocha
            .run(() => resolve(r))
            .on('pass', () => r.passed++)
            .on('pending', () => r.skipped++)
            .on('fail', (t, e) => {
              r.failed++
              r.failures.push([t.fullTitle(), e.message])
            })
        })
      })
    },
  }
}

for (const id of targets) {
  const { cwd, commit, tag } = checkout(id)
  for (const baseline of args.includes('--both') ? [true, false] : [args.includes('--reference')]) {
    const entry = pathFor(id, baseline)
    const label = id + '-' + (baseline ? 'reference' : 'candidate')
    const out = { commit, tag, sha256: sha(readFileSync(entry)), engines: {} }
    if (addon) {
      out.addon = 'dexie-export-import@4.4.2'
      out.temporaryProfile = profile
      out.context = workerMode ? 'worker' : 'window'
      out.watchdogMs = complete ? 1800000 : extended ? 600000 : 90000
    } else types(id, cwd, entry)
    const modified = !baseline && buffered
    if (modified) {
      out.addon = '@quarkstore/dexie/export-import'
      out.extensionSha256 = sha(readFileSync(dirname(entry) + '/export-import.js'))
      if (portable) out.portable = sha(readFileSync(dirname(entry) + '/portable-blobs.js'))
    }
    const suite = await (id === 'idb' ? idbSuite : dexieSuite)(cwd, entry, modified)
    for (let round = 1; round <= (matrix ? 3 : 1); round++) {
      for (const name of engines) {
        console.log('Testing', label, name)
        const measure = () =>
          run(
            name,
            suite.files,
            async (page, version) => ({
              version,
              ...(await suite.execute(page)),
            }),
            profile,
          )
        // Run two independent origins at once to test timing sensitivity.
        // Do not modify the query deadlines or overwrite isolated results.
        const runs = await Promise.all(paired ? [measure(), measure()] : [measure()])
        for (const [lane, results] of runs.entries()) {
          const key = matrix ? name + '-' + round : name
          out.engines[paired ? key + '-' + lane : key] = results
          console.log(
            label,
            name,
            results.passed,
            'passed',
            results.failed,
            'failed',
            results.skipped,
            'skipped',
            JSON.stringify(results.failures.slice(0, 2)).slice(0, 410),
          )
          if (
            results.passed !== (matrix ? 1 : addon ? 8 : id === 'idb' ? 93 : 317) ||
            results.failed ||
            results.failures.length ||
            results.failedAssertions ||
            results.skipped
          )
            process.exitCode = 1
        }
        save(
          label +
            (engines.length === 3 ? '' : '-' + engines.join('-')) +
            (paired ? '-matrix-paired' : matrix ? '-matrix' : addon ? '-export-import' : '') +
            (modified ? '-buffered' : '') +
            (modified && portable ? '-portable' : '') +
            (profile ? '-profile' : '') +
            (extended ? '-extended' : complete ? '-complete' : workerMode ? '-worker' : ''),
          out,
        )
      }
    }
  }
}

async function dexieSuite(cwd, entry, modified) {
  const extension = addon && (modified ? dirname(entry) + '/export-import.js' : await exportImport())
  const read = (path) => readFileSync(cwd + '/test/' + path, 'utf8')
  const bundle = await build({
    entryPoints: [cwd + (addon ? '/addons/dexie-export-import/test/index.ts' : '/test/tests-all.js')],
    bundle: true,
    write: false,
    platform: 'browser',
    target: 'es2020',
    nodePaths: [fixtures],
    alias: { dexie: entry },

    plugins: [
      {
        name: 'qunit-tests',
        setup(b) {
          if (modified && portable) {
            b.onLoad({ filter: /export-import\.js$/ }, ({ path }) => ({
              contents:
                "import { portableBlobs } from './portable-blobs.js'; import DB from './index.js'; DB.addons.push(portableBlobs);\n" +
                readFileSync(path, 'utf8'),
            }))
          }
          if (addon)
            b.onResolve({ filter: /^(dexie-export-import|\.\.\/src)$/ }, () => ({ path: extension }))
          // Match the original test/tsconfig.json. Some test files rely on ES5
          // lowering of block-scoped declarations, even on modern engines.
          b.onLoad({ filter: /\.[tj]s$/ }, ({ path }) => {
            if (!path.startsWith(resolve(cwd, 'test'))) return
            const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), {
              fileName: path,
              compilerOptions: {
                allowJs: true,
                target: ts.ScriptTarget.ES5,
                module: ts.ModuleKind.ES2015,
                downlevelIteration: true,
                importHelpers: true,
              },
            })
            // This one file uses QUnit's global module(), shadowed by the CommonJS wrapper.
            const bindings = path.endsWith('tests-chrome-transaction-durability.js')
              ? "import {module} from 'QUnit';"
              : ''
            return { contents: bindings + outputText, loader: 'js' }
          })
          b.onResolve({ filter: /^[Qq][Uu]nit$/ }, () => ({ path: 'QUnit', namespace: 'tool' }))
          b.onLoad({ filter: /.*/, namespace: 'tool' }, () => ({
            contents: 'module.exports=self.QUnit',
          }))
          // Exercise the range operations of the package under test.
          b.onResolve({ filter: /^\.\.\/src\/helpers\/rangeset$/ }, () => ({ path: entry }))
        },
      },
    ],
  })
  const worker = readFileSync(dirname(entry) + '/dist/dexie.js', 'utf8')
  const qunit = readFileSync(fixtures + '/qunitjs/qunit/qunit.js', 'utf8')
  function setupQUnit() {
    const r = (self.result = {
      passed: 0,
      failed: 0,
      skipped: 0,
      assertions: 0,
      failures: [],
      tests: [],
    })
    QUnit.config.reorder = false
    QUnit.config.testTimeout = 90000
    QUnit.log((d) => {
      if (!d.result) {
        const result = [d.module, d.name, String(d.message).slice(0, 380)]
        // Preserve numeric comparisons without serializing arbitrary test objects.
        if (typeof d.actual === 'number' && typeof d.expected === 'number')
          result.push('expected ' + d.expected + ', received ' + d.actual)
        if (d.module === 'live-query' && d.name === 'Full use case matrix') {
          // Dexie's deepEqual passes JSON strings to QUnit. Never throw from a
          // failure reporter or interrupt the remaining mutations in the test.
          try {
            const decode = (v) => (typeof v === 'string' ? JSON.parse(v) : v)
            const actual = decode(d.actual)
            const expected = decode(d.expected)
            if (actual && expected && typeof actual === 'object' && typeof expected === 'object') {
              const keys = Object.keys(expected)
              result.push({
                missing: keys.filter((k) => !Object.hasOwn(actual, k)),
                extra: Object.keys(actual).filter((k) => !Object.hasOwn(expected, k)),
                changed: keys.filter(
                  (k) =>
                    Object.hasOwn(actual, k) &&
                    JSON.stringify(expected[k]) !== JSON.stringify(actual[k]),
                ),
              })
            }
          } catch {
            // QUnit errors and timeouts need only the original failure message.
          }
        }
        r.failures.push(result)
        console.log('QS: failure ' + result)
      }
    })
    QUnit.testStart((d) => {
      self.current = d.module + ' ' + d.name
    })
    QUnit.testDone((d) => {
      r.tests.push({
        module: d.module,
        name: d.name,
        total: d.total,
        failed: d.failed,
        ms: d.runtime,
      })
      r[d.skipped ? 'skipped' : d.failed ? 'failed' : 'passed']++
      if (r.tests.length % 40 === 0)
        console.log('QS: ' + r.tests.length + ' tests, ' + r.failed + ' failed')
    })
    QUnit.done((d) => {
      r.assertions = d.total
      r.failedAssertions = d.failed
      self.finished = true
    })
  }
  if (workerMode) {
    // Load QUnit via its CommonJS export in a real dedicated worker.
    // No DOM or FileReader polyfill. The add-on selects its own I/O path.
    const script = [
      "self.exports = self; importScripts('/qunit.js'); delete self.exports;",
      'QUnit.config.autostart = false; QUnit.load();',
      '(' + setupQUnit.toString() + ')();',
      'QUnit.done(() => postMessage({...self.result, fileReaderSync:typeof FileReaderSync === "function"}));',
      "importScripts('/suite.js'); QUnit.start();",
    ].join('\n')
    return {
      files: { '/qunit.js': qunit, '/suite.js': bundle.outputFiles[0].text, '/run.js': script },
      execute(page) {
        return page.evaluate(
          () =>
            new Promise((resolve, reject) => {
              const instance = new Worker('/run.js')
              const clock = setTimeout(() => {
                instance.terminate()
                reject(Error('Worker timed out'))
              }, 180000)
              instance.onerror = (e) => {
                clearTimeout(clock)
                reject(Error(e.message + ' ' + e.filename + ':' + e.lineno))
              }
              instance.onmessage = (e) => {
                clearTimeout(clock)
                instance.terminate()
                resolve(e.data)
              }
            }),
        )
      },
    }
  }
  return {
    files: { '/base/test/worker.js': read('worker.js'), '/base/dist/dexie.js': worker },
    async execute(page) {
      await page.addInitScript({ content: qunit + '\n;' + read('karma-env.js') })
      await page.reload()
      await page.evaluate(setupQUnit)
      // Keep the timed 90-second result intact. The separate I/O diagnostic
      // only asks whether the add-on can complete and verify all bytes.
      if (extended || complete)
        await page.evaluate(
          (ms) => {
            QUnit.config.testTimeout = ms
          },
          complete ? 1800000 : 600000,
        )
      if (matrix)
        await page.evaluate(() => {
          QUnit.config.filter = 'Full use case matrix'
        })
      await page.addScriptTag({ content: bundle.outputFiles[0].text })
      await page.evaluate(() => QUnit.start())
      try {
        await page.waitForFunction(() => window.finished, null, {
          timeout: complete ? 1920000 : 1200000,
        })
      } catch (e) {
        console.error(await page.evaluate(() => [window.current, window.result.tests.length]))
        throw e
      }
      return page.evaluate(() => window.result)
    },
  }
}
