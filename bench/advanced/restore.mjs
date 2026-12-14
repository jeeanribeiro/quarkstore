// Cross-provider verification of the real extension, with the default chunk
// size. This complements the unmodified 1 KiB stress test in upstream.mjs.
import { build } from 'esbuild'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { checkout, run, engines, save, sha, pathFor } from './tools.mjs'
import { exportImport } from './extension.mjs'

checkout('dexie')
const buffered = process.argv.includes('--buffered')
const addon = await exportImport()
const optimized = resolve('packages/dexie/dist/export-import.js')
const scripts = []
const hashes = {}
for (const label of ['Original', 'Preview']) {
  const entry = pathFor('dexie', label === 'Original')
  hashes[label] = sha(readFileSync(entry))
  const output = await build({
    stdin: {
      contents:
        "export {default as Dexie} from 'dexie';export {importDB,exportDB,importInto} from 'dexie-export-import'",
      resolveDir: resolve('.'),
    },
    alias: { dexie: entry, 'dexie-export-import': buffered && label === 'Preview' ? optimized : addon },
    bundle: true,
    write: false,
    target: 'es2020',
    format: 'iife',
    globalName: label,
  })
  scripts.push(output.outputFiles[0].text)
}

async function test() {
  const text = '让我们说中文\n'.repeat(1000)
  const rows = 1000
  const results = []
  for (const [from, to] of [
    [Original, Preview],
    [Preview, Original],
  ]) {
    const name = 'qs-unicode-default'
    const backup = name + '-import'
    const db = new from.Dexie(name)
    let restored, reopened
    try {
      db.version(1).stores({ items: '++id,text' })
      await db.table('items').bulkAdd(Array.from({ length: rows }, (_, i) => ({ id: i + 1, text })))
      const archive = await from.exportDB(db)
      db.close()
      const start = performance.now()
      restored = await to.importDB(archive, { name: backup })
      const restoreMs = performance.now() - start
      restored.close()
      reopened = new from.Dexie(backup)
      await reopened.open()
      const values = await reopened.table('items').toArray()
      if (values.length !== rows || values.some((r, i) => r.id !== i + 1 || r.text !== text))
        throw Error('Unicode mismatch after restore and reopen')
      reopened.close()

      // A late duplicate must undo writes from earlier chunks as well.
      await restored.open()
      const items = restored.table('items')
      await items.clear()
      await items.add({ id: rows, text: 'keep' })
      const error = await to.importInto(restored, archive, { acceptNameDiff: true }).then(
        () => '',
        (e) => e.name,
      )
      const final = await items.toArray()
      if (
        error !== 'BulkError' ||
        final.length !== 1 ||
        final[0].id !== rows ||
        final[0].text !== 'keep'
      )
        throw Error('Expected atomic rollback after a late conflict')
      results.push({
        from: from === Original ? 'original' : 'preview',
        rows,
        bytes: archive.size,
        restoreMs,
        allKeysAndStringsEqual: true,
        lateConflictRolledBack: true,
      })
    } finally {
      db.close()
      restored?.close()
      reopened?.close()
      await from.Dexie.delete(name)
      await from.Dexie.delete(backup)
    }
  }
  return results
}

const report = { hashes, addon: 'dexie-export-import@4.4.2', temporaryProfile: true, engines: {} }
if (buffered) report.previewExtension = sha(readFileSync(optimized))
for (const engine of engines) {
  report.engines[engine] = await run(
    engine,
    {},
    async (page, version) => {
      for (const content of scripts) await page.addScriptTag({ content })
      return { version, results: await page.evaluate(test) }
    },
    true,
  )
  console.log(engine, report.engines[engine].results)
  save(
    'database-restore' +
      (buffered ? '-buffered' : '') +
      (engines.length === 3 ? '' : '-' + engines.join('-')),
    report,
  )
}
