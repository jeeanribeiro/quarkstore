// Independently recompute every displayed timing from the checked-in pairs.
// Run after building the two previews with the pinned toolchain.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { complete } from './device-results.mjs'

const inputs = Object.fromEntries(
  ['idb', 'dexie'].map((pkg) => [
    pkg,
    createHash('sha256').update(readFileSync('packages/' + pkg + '/dist/index.js')).digest('hex'),
  ]),
)
for (const [device, platform, browser] of [
  ['ios', 'iPhone', 'Version/16.6.2'],
  ['android', 'Android', 'Chrome/158.0.0.0'],
]) {
  const report = JSON.parse(readFileSync('site/public/scoped/database-device-' + device + '.json'))
  assert.deepEqual(report.inputs, inputs, 'Device check needs a new build on ' + device)
  assert.equal(report.buildId, '8c45a86d0cfb0ade')
  assert.equal(report.receivedAt.slice(0, 10), '2026-12-14')
  assert(report.client.includes(platform) && report.client.includes(browser))
  assert(!report.failed && complete(report), 'Incomplete device report on ' + device)
}
console.log('Verified both physical device reports against the compiled previews')

let rows = 0
for (const file of [
  'idb-apps',
  'idb-apps-legacy',
  'idb-apps-firefox',
  'idb-apps-firefox-snapshot',
  'tldraw-editor',
  'dexie-apps',
  'dexie-apps-chromium',
  'dexie-apps-firefox',
  'dexie-apps-legacy',
  'vue-todo',
  'vue-todo-legacy',
  'idb-apps-firefox-repeat',
  'dexie-apps-firefox-repeat',
  'vue-todo-firefox-repeat',
  'vue-todo-webkit-repeat',
]) {
  const data = JSON.parse(readFileSync('site/public/scoped/' + file + '.json'))
  const pkg = /^(dexie|vue)/.test(file) ? 'dexie' : 'idb'
  assert.equal(data.candidate, inputs[pkg], 'Re-measure ' + file + ' for the current build')
  const tested = data.engines ?? { chromium: data }
  const editor = file === 'tldraw-editor'
  assert.deepEqual(
    Object.keys(tested).sort(),
    editor || file.endsWith('-chromium')
      ? ['chromium']
      : file.includes('-webkit')
        ? ['webkit']
        : file.includes('-firefox')
          ? ['firefox']
          : ['chromium', 'firefox', 'webkit'],
  )
  for (const [browser, result] of Object.entries(tested)) {
    const vue = file.startsWith('vue-')
    if (editor || vue) assert.equal(result.rollback, true)
    const n = /-(snapshot|repeat)$/.test(file)
      ? 100
      : editor
        ? 12
        : browser === 'webkit' && !vue
          ? 10
          : 20
    assert.equal(result.rounds ?? result.options.rounds, n)
    for (const record of Object.values(result.results)) {
      const pairs = record.samples ?? record.pairs
      assert.equal(pairs.length, n)
      assert(
        pairs.every((pair) => pair.length === 2 && pair.every((ms) => Number.isFinite(ms) && ms >= 0)),
      )
      for (const pct of [50, 95]) {
        const rank = Math.ceil((n * pct) / 100) - 1
        const expected = [0, 1].map(
          (index) => pairs.map((pair) => pair[index]).sort((a, b) => a - b)[rank],
        )
        assert.deepEqual(record['p' + pct], expected)
      }
      assert.equal(record.wins, pairs.filter(([a, b]) => a > b).length)
      if ('delta' in record) {
        const deltas = pairs.map(([a, b]) => b - a).sort((a, b) => a - b)
        assert.equal(record.delta, deltas[Math.ceil(n / 2) - 1])
      }
      rows++
    }
  }
}
console.log('Verified paired timings and candidate hashes for', rows, 'comparisons')
