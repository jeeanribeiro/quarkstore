import {
  readFileSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { platform, scoped, metadata, npm } from './packages.mjs'
import assert from 'node:assert/strict'

const dir = 'site/public/platform/'
const root = 'https://jeanribeiro.dev/quarkstore/'
// Published archives can differ from local packs in executable bits and Wasm build output.
const release = process.env.QUARKSTORE_RELEASE_DIR
const reviewed = release && JSON.parse(readFileSync(join(release, 'release.json'), 'utf8'))
if (release) assert.equal(reviewed.length, 14)
mkdirSync(dir, { recursive: true })
const manifest = []
const packages = []
const docs = []
const title =
  '# QuarkStore\n\n> Typed local storage on IndexedDB for JavaScript and TypeScript. Choose @quarkstore/db for new tables, @quarkstore/core for string keys, or a migration adapter for an existing application.\n'
const index = [
  title,
  '## Getting started',
  `- [Upgrade to ${metadata('db').pkg.version}](${root}release-2-0) covers update callbacks, Sync tables and rollback to 1.1.0.`,
  '- [Upgrade to 1.1.0](' + root + 'release-1-1) covers query plans, migrations and sync recovery.',
  '- [Choose a package](' +
    root +
    'packages): Indexed records, string keys or an existing library API.',
  '- [Migration](' + root + 'migration): Keep the existing API or import records into a new database.',
  '- [Common questions](' + root + 'answers): Package selection, offline access and benchmark limits.',
  '',
  '- [Quick start](' + root + 'db): Define a schema, query an index and run the examples.',
  '- [Integration rules](' + root + 'agents): Transactions, migration and verification.',
  '- [Package metadata](' +
    root +
    'platform/packages.json): Exports, dependencies, peers, versions and hashes.',
  '- [Complete reference](' + root + 'llms-full.txt): Plain Markdown for all 14 packages.',
  '- [Measurements](' + root + 'db-benchmarks): Methods, slower cases and raw samples.',
  '',
  '## Packages',
  '',
]
const stage = mkdtempSync(join(tmpdir(), 'quark-docs-'))
try {
  for (const id of [...platform, 'wasm', ...scoped, 'quarkstore']) {
    const { dir: source, archive, filename, pkg } = metadata(id)
    const [info] = JSON.parse(
      npm(['pack', './' + source, '--json', '--ignore-scripts', '--pack-destination', stage]),
    )
    assert.equal(info.filename, filename)
    assert.equal(info.name, pkg.name)
    assert(
      info.files.some((f) => f.path === pkg.main.replace(/^\.\//, '')),
      'Build ' + pkg.name + ' before generating docs',
    )
    if (id === 'wasm')
      assert(
        info.files.some((f) => f.path === 'dist/codec.wasm'),
        'Run npm run wasm:build first',
      )
    const file = release ? join(release, archive) : join(stage, filename)
    const bytes = readFileSync(file)
    const sha = createHash('sha256').update(bytes).digest('hex')
    const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
    if (release) {
      const entry = reviewed.find((p) => p.name === pkg.name)
      assert.equal(entry?.version, pkg.version, pkg.name)
      assert.equal(entry.archive, archive)
      assert.equal(entry.sha256, sha, archive)
      assert.equal(entry.integrity, integrity, archive)
      assert.deepEqual(entry.exports, Object.keys(pkg.exports))
      assert.deepEqual(entry.dependencies, pkg.dependencies || {})
      assert.deepEqual(entry.peers, pkg.peerDependencies || {})
    } else assert.equal(integrity, info.integrity)
    copyFileSync(file, dir + archive)
    writeFileSync(dir + archive + '.sha256', sha + '  ' + archive + '\n')
    if (id === 'quarkstore')
      for (const suffix of ['', '.sha256'])
        copyFileSync(dir + archive + suffix, 'site/public/' + archive + suffix)
    if (platform.includes(id) || id === 'wasm') manifest.push({ name: pkg.name, archive, sha })
    const url =
      root +
      (platform.includes(id) || id === 'wasm'
        ? 'platform/' + id
        : id === 'quarkstore'
          ? 'guide'
          : ['dexie', 'idb'].includes(id)
            ? 'databases#' + id
            : 'packages#' + id)
    packages.push({
      name: pkg.name,
      version: pkg.version,
      description: pkg.description,
      docs: url,
      source: 'https://github.com/jeeanribeiro/quarkstore/tree/main/' + source,
      archive: root + 'platform/' + archive,
      sha256: sha,
      integrity,
      license: pkg.license,
      exports: Object.keys(pkg.exports),
      dependencies: pkg.dependencies || {},
      peers: pkg.peerDependencies || {},
    })
    index.push('- [' + pkg.name + '](' + url + '): ' + pkg.description)
    docs.push(readFileSync(source + '/README.md', 'utf8').trim())
  }
} finally {
  rmSync(stage, { recursive: true, force: true })
}
assert.equal(new Set(packages.map((p) => p.archive)).size, 14)
writeFileSync(dir + 'manifest.json', JSON.stringify(manifest, null, 2))
writeFileSync(dir + 'packages.json', JSON.stringify(packages, null, 2) + '\n')
writeFileSync('site/public/llms.txt', index.join('\n') + '\n')
function referencePage(name) {
  return readFileSync('site/' + name + '.md', 'utf8')
    .replace(/\]\(\.\/([^)#]+)/g, (_, path) => '](' + root + path.replace(/\.md$/, ''))
    .replaceAll('](#', '](' + root + name + '#')
}
writeFileSync(
  'site/public/llms-full.txt',
  [
    title,
    referencePage('agents'),
    referencePage('answers'),
    referencePage('release-2-0').replace(
      '](../packages/sync/README.md#',
      '](' + root + 'platform/sync#',
    ),
    referencePage('release-1-1')
      .replace(/^<script setup>[\s\S]*?<\/script>\s*/, '')
      .replace('<IndexComparison />', '[Run the comparison](' + root + 'release-1-1)'),
    ...docs,
  ].join('\n\n---\n\n') + '\n',
)
for (const file of readdirSync('bench/db/results').filter((name) => name.endsWith('.json')))
  copyFileSync('bench/db/results/' + file, dir + file)
for (const file of [
  'sizes.json',
  'summary.json',
  'stable-summary.json',
  'candidate-summary.json',
  'related-summary.json',
])
  copyFileSync('bench/db/' + file, dir + file)
