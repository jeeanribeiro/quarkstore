import { build } from 'esbuild'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { checkout, engines, pathFor, run, save, sha, fixtures } from './tools.mjs'

const { cwd, commit } = checkout('dexie')
const library = cwd + '/libs/dexie-react-hooks'
const report = { commit, hooks: JSON.parse(readFileSync(library + '/package.json')).version }
for (const baseline of [true, false]) {
  const entry = pathFor('dexie', baseline)
  const label = baseline ? 'reference' : 'candidate'
  const out = (report[label] = { sha256: sha(readFileSync(entry)), engines: {} })
  const bundle = await build({
    entryPoints: [library + '/test/index.ts'],
    target: 'es2020',
    format: 'iife',
    bundle: true,
    write: false,
    alias: { dexie: entry },
    nodePaths: [resolve('bench/editor/node_modules')],
    define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [
      {
        name: 'qunit',
        setup(b) {
          b.onResolve({ filter: /^qunit$/ }, () => ({ path: 'qunit', namespace: 'suite' }))
          b.onLoad({ filter: /.*/, namespace: 'suite' }, () => ({
            contents: 'module.exports=window.QUnit',
          }))
        },
      },
    ],
  })
  for (const engine of engines) {
    const result = (out.engines[engine] = await run(engine, {}, async (page, version) => {
      await page.addInitScript({
        content:
          readFileSync(fixtures + '/qunit/qunit/qunit.js', 'utf8') + '\n;QUnit.config.autostart=false',
      })
      await page.reload()
      await page.evaluate(() => {
        QUnit.config.reorder = false
        window.report = { tests: [], failures: [] }
        QUnit.testDone((t) =>
          window.report.tests.push({
            name: t.name,
            total: t.total,
            failed: t.failed,
            skipped: t.skipped,
          }),
        )
        QUnit.log((a) => {
          if (!a.result) window.report.failures.push(String(a.message).slice(0, 300))
        })
        QUnit.done((r) => (window.report.summary = r))
      })
      await page.addScriptTag({ content: bundle.outputFiles[0].text })
      await page.evaluate(() => QUnit.start())
      await page.waitForFunction(() => !!window.report.summary, null, { timeout: 90000 })
      return { version, ...(await page.evaluate(() => window.report)) }
    }))
    console.log(label, engine, result.tests.length, result.summary, result.failures)
    if (
      result.tests.length !== 4 ||
      result.tests.some((t) => t.skipped || t.failed || !t.total) ||
      result.summary.failed ||
      result.failures.length
    )
      process.exitCode = 1
    save('dexie-react-hooks' + (engines.length === 3 ? '' : '-' + engines.join('-')), report)
  }
}
