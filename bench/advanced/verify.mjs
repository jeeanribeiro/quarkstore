// Independently recompute every displayed timing from the checked-in pairs.
// Run after building the two previews with the pinned toolchain.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { complete, completeAll, completeArchived, completeCurrent } from './device-results.mjs'

const fresh = process.argv.includes('--fresh')
const compiled = Object.fromEntries(
  ['core', 'localforage', 'idb-keyval', 'idb', 'dexie'].map((pkg) => [
    pkg,
    createHash('sha256')
      .update(readFileSync('packages/' + pkg + '/dist/index.js'))
      .digest('hex'),
  ]),
)
// Keep the current binary verification separate from historical timings.
// A new build must be verified on all desktop engines before it can replace this evidence.
const evidence = (file) =>
  JSON.parse(readFileSync('bench/evidence/2026-12-14-scoped/' + file + '.json'))
const desktop = evidence('all-devices-desktop')
const historical = desktop.inputs
for (const name of ['export-import', 'portable-blobs'])
  compiled[name] = createHash('sha256')
    .update(readFileSync('packages/dexie/dist/' + name + '.js'))
    .digest('hex')
for (const file of ['batch', 'store', 'compact', 'batch-worker'])
  compiled['keyval-' + file] = createHash('sha256')
    .update(readFileSync('packages/idb-keyval/dist/' + file + '.js'))
    .digest('hex')
const alpha5 = JSON.parse(readFileSync('bench/evidence/2026-12-15/desktop.json'))
for (const result of Object.values(alpha5.results)) assert(completeAll(result))
const initial = JSON.parse(readFileSync('bench/evidence/2026-12-15/alpha6-initial-desktop.json'))
for (const result of Object.values(initial.results)) assert(completeCurrent(result))
const alpha6 = JSON.parse(readFileSync('bench/evidence/2026-12-15/alpha6-desktop.json'))
// The 1.0.0 ESM/CJS singleton key includes the release version. Bind each
// phone report to its actual build, and require a fresh desktop run for 1.0.
const stable = JSON.parse(readFileSync('bench/evidence/2026-12-17/stable-desktop.json'))
assert.notEqual(alpha6.inputs.dexie, stable.inputs.dexie)
assert.deepEqual({ ...stable.inputs, dexie: alpha6.inputs.dexie }, alpha6.inputs)
const historicalDexie = readFileSync('packages/dexie/dist/index.js', 'utf8').replace(
  '@quarkstore/dexie/1.0.0',
  '@quarkstore/dexie/1.0.0-alpha.6',
)
assert.equal(createHash('sha256').update(historicalDexie).digest('hex'), alpha6.inputs.dexie)
// The optional reader shares a source file with the writer. Esbuild also
// renamed local bindings in the otherwise unchanged, tree-shaken worker.
const current = JSON.parse(readFileSync('bench/evidence/2026-12-17/integer-ranges-desktop.json'))
const changes = Object.keys(current.inputs).filter((key) => current.inputs[key] !== stable.inputs[key])
assert.deepEqual(changes.sort(), ['keyval-batch', 'keyval-batch-worker'])
assert.deepEqual(Object.keys(current.inputs).sort(), Object.keys(stable.inputs).sort())
assert.deepEqual(compiled, current.inputs, 'Desktop checks must be repeated after rebuilding')
for (const name of ['chromium', 'firefox', 'webkit']) {
  assert(completeCurrent(alpha6.results[name]))
  assert.equal(alpha6.results[name].observed.compact, 'pass')
  assert(completeCurrent(stable.results[name]))
  assert.equal(stable.results[name].observed.compact, 'pass')
  assert(completeCurrent(current.results[name]))
  assert.equal(current.results[name].observed.compact, 'pass')
}
for (const [device, platform] of [
  ['ios', 'iPhone'],
  ['android', 'Android'],
]) {
  const phone = JSON.parse(readFileSync('site/public/dec15/alpha6-' + device + '.json'))
  assert.equal(phone.buildId, '703205d03e4fa1df')
  assert.deepEqual(phone.inputs, alpha6.inputs)
  assert.deepEqual(phone.checks, alpha6.results.webkit.checks)
  assert(phone.client.includes(platform) && !phone.failed && completeCurrent(phone))
  assert.equal(phone.observed.nativeBlobs, 'true')
  const sample = JSON.parse(readFileSync('site/public/dec15/' + device + '.json'))
  assert.equal(sample.buildId, '138ee06f3e329990')
  assert.deepEqual(sample.inputs, alpha5.inputs)
  assert(sample.client.includes(platform) && !sample.failed && completeAll(sample))
}
const measured = (file) => JSON.parse(readFileSync('site/public/dec15/' + file + '.json'))
for (const suffix of ['linux', 'windows', 'alpha6-linux', 'indexed-linux', 'indexed-windows']) {
  const { providers, engines } = measured('excalidraw-batch-' + suffix)
  assert.deepEqual(providers, ['Stock', 'Previous', 'Current', 'Optimized'])
  if (suffix === 'alpha6-linux')
    assert.equal(
      measured('excalidraw-batch-' + suffix).worker.sha256,
      initial.inputs['keyval-batch-worker'],
    )
  const expected = ['chromium', 'firefox', 'webkit']
  if (suffix.startsWith('indexed-')) {
    const report = measured('excalidraw-batch-' + suffix)
    assert.equal(report.worker.sha256, stable.inputs['keyval-batch-worker'])
    assert.deepEqual(report.sources, measured('excalidraw-batch-indexed-linux').sources)
    for (const [engine, values] of Object.entries(engines))
      assert.equal(values.threaded, suffix === 'indexed-windows' && engine === 'webkit')
  }
  if (suffix.endsWith('windows')) expected.push('chrome', 'msedge')
  assert.deepEqual(Object.keys(engines).sort(), expected.sort())
  for (const { stats, partial } of Object.values(engines)) {
    assert.equal(partial.length, 4)
    assert(partial.every((x) => x.saved === 47 && x.failed === 1 && x.unchanged))
    assert.deepEqual(
      stats.map((x) => x.method),
      ['load', 'save'],
    )
    for (const result of stats) {
      assert.equal(result.samples.length, 40)
      assert(
        result.samples.every(
          (row) => row.length === 4 && row.every((x) => Number.isFinite(x) && x >= 0),
        ),
      )
      for (const q of [50, 95]) {
        const expected = providers.map(
          (_, i) =>
            +result.samples
              .map((row) => row[i])
              .sort((a, b) => a - b)
              [Math.ceil((q * result.samples.length) / 100) - 1].toFixed(2),
        )
        assert.deepEqual(result['p' + q], expected)
      }
    }
  }
}
for (const file of ['downstream-linux', 'downstream-chromium-repeat-linux']) {
  const report = measured(file)
  for (const key of ['localforage', 'idb-keyval'])
    assert.equal(report.packages[key], alpha5.inputs[key])
}
for (const file of ['jupyterlite-linux', 'jupyterlite-repeat-linux']) {
  const report = measured(file)
  assert.equal(report.package, compiled.localforage)
  assert(Object.values(report.engines).every((engine) => engine.rollback))
}
const codecs = measured('variants-linux')
assert.equal(codecs.interop, 3000)
assert.equal(codecs.corruption, 3000)
assert.equal(measured('wasm-roundtrip-linux').sources['/dist/codec.wasm'], codecs.wasm.Oz.sha256)
if (process.argv.includes('--current')) {
  const local = (file) => JSON.parse(readFileSync('artifacts/' + file + '.json'))
  const ran = local('all-devices-desktop')
  assert.deepEqual(ran.inputs, compiled)
  for (const name of ['chromium', 'firefox', 'webkit']) {
    assert(completeCurrent(ran.results[name]))
    for (const [pkg, count] of [
      ['dexie', 317],
      ['idb', 93],
    ]) {
      const run = local(pkg + '-candidate')
      assert.equal(run.sha256, compiled[pkg])
      const { passed, failed, skipped } = run.engines[name]
      assert.deepEqual([passed, failed, skipped], [count, 0, 0])
    }
  }
}
assert.equal(historical.dexie, '1120ba1f9fa639bf8326573fd76656f17b7d866fa0d580869bb1744fb7df3dc8')
assert.equal(
  historical['idb-keyval'],
  'f5054ed2d1050552e34150d348841ce1b7941286eb05e58377b4ac7031aae9c6',
)
assert.equal(historical.localforage, '5b814aaad1fadfae8487c66fd4cb52edbd6263634f9ce313dc767ac97c7c7d57')
for (const pkg of ['core', 'idb'])
  assert.equal(
    historical[pkg],
    JSON.parse(readFileSync('bench/evidence/2026-12-14-compat/desktop.json')).inputs[pkg],
  )
for (const engine of ['chromium', 'firefox', 'webkit']) {
  assert(completeArchived(desktop.results[engine]), engine + ' combined device fixture')
  for (const [pkg, expected] of [
    ['idb', 93],
    ['dexie', 317],
  ]) {
    const result = evidence(pkg + '-candidate')
    assert.equal(result.sha256, historical[pkg])
    const { passed, failed, skipped } = result.engines[engine]
    assert.deepEqual([passed, failed, skipped], [expected, 0, 0])
  }
}
for (const n of [1, 2, 3]) {
  const result = evidence('dexie-candidate-firefox-' + n)
  assert.equal(result.sha256, historical.dexie)
  const { tests, failures, passed } = result.engines.firefox
  const cap = tests.filter((r) => r.module === 'maxConnections')
  assert.equal(cap.length, 2)
  assert(cap.every((row) => row.failed === 0 && row.total > 0))
  // Keep the observed timing failure visible. It is never counted as a pass.
  assert.equal(passed, n === 3 ? 316 : 317)
  if (n === 3)
    assert(
      failures.length > 0 &&
        failures.every(([module, name]) => module === 'live-query' && name === 'Full use case matrix'),
    )
}
console.log('Current package digests, desktop checks and Linux connection regression verified')
// Historical measurements are identified by the actual alpha.3 module digests.
// A fresh run must match the currently compiled modules instead.
const archived = {
  idb: '6b5a7aafb9349c53bc67682b8e9be62c7fdbec435bf29a3273879f160b4af5a9',
  dexie: '8aa734e5fb705b36d5d23a155760ccaec5e223d84039b4e515f8974522580222',
}
const inputs = fresh ? compiled : archived
for (const [device, platform, browser] of [
  ['ios', 'iPhone', 'Version/16.6.2'],
  ['android', 'Android', 'Chrome/158.0.0.0'],
]) {
  const latest = JSON.parse(readFileSync('site/public/scoped/all-device-' + device + '.json'))
  assert.equal(latest.buildId, '1bcf3ed6c8d056f2')
  assert.deepEqual(latest.inputs, historical, 'Unexpected historical device build on ' + device)
  assert(latest.client.includes(platform) && latest.client.includes(browser))
  assert(!latest.failed && completeArchived(latest))
  const report = JSON.parse(readFileSync('site/public/scoped/database-device-' + device + '.json'))
  assert.deepEqual(report.inputs, archived, 'Unexpected archived device build on ' + device)
  assert.equal(report.buildId, '8c45a86d0cfb0ade')
  assert.equal(report.receivedAt.slice(0, 10), '2026-12-14')
  assert(report.client.includes(platform) && report.client.includes(browser))
  assert(!report.failed && complete(report), 'Incomplete device report on ' + device)
}
console.log('Verified current and historical phone reports against their matching builds')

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
  const data = JSON.parse(readFileSync((fresh ? 'artifacts/' : 'site/public/scoped/') + file + '.json'))
  const pkg = /^(dexie|vue)/.test(file) ? 'dexie' : 'idb'
  assert.equal(data.candidate, inputs[pkg], 'Unexpected digest for ' + file)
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
    // apps.mjs runs a compact WebKit workload only on Windows.
    const compact = browser === 'webkit' && data.platform === 'win32'
    if (!editor && !vue) assert.equal(result.options.compact, compact, file + ' / ' + browser)
    const n = /-(snapshot|repeat)$/.test(file) ? 100 : editor ? 12 : compact && !vue ? 10 : 20
    assert.equal(result.rounds ?? result.options.rounds, n, file + ' / ' + browser)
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
