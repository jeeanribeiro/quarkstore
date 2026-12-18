import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { metadata, platform, scoped } from './packages.mjs'
import { dependencyOrder, packageTag, verifyPublished } from './release-plan.mjs'

const seen = new Set()
const archives = [...platform, ...scoped, 'wasm', 'quarkstore'].map((id) => {
  const { archive, pkg, dir } = metadata(id)
  const { name, version, license } = pkg
  assert.equal(name, id === 'quarkstore' ? 'quarkstore-idb' : '@quarkstore/' + id)
  const tag = packageTag(pkg)
  assert(!pkg.private && !seen.has(archive))
  seen.add(archive)
  const file = 'artifacts/' + archive
  const bytes = readFileSync(file)
  const digest = (alg, encoding) => createHash(alg).update(bytes).digest(encoding)
  const sha256 = digest('sha256', 'hex')
  const integrity = 'sha512-' + digest('sha512', 'base64')
  assert.equal(readFileSync(file + '.sha256', 'utf8').trim(), sha256 + '  ' + archive)
  // Read the actual tarball, including the package name in case of a filename collision.
  const inside = (path) => execFileSync('tar', ['-xOf', file, 'package/' + path], { encoding: 'utf8' })
  const packed = JSON.parse(inside('package.json'))
  assert.equal(packed.name, name)
  assert.equal(packed.version, version)
  assert.deepEqual(packed.publishConfig, pkg.publishConfig, name + ': packed publishConfig differs')
  assert.deepEqual(packed.dependencies, pkg.dependencies)
  assert.deepEqual(packed.exports, pkg.exports)
  assert.equal(packed.license, license)
  const docs = inside('README.md').replaceAll('\r', '')
  assert.equal(docs, readFileSync(dir + '/README.md', 'utf8').replaceAll('\r', ''))
  assert(docs.includes('npm install ' + name))
  assert(inside('LICENSE').length > 100)
  return {
    name,
    version,
    tag,
    archive,
    sha256,
    integrity,
    license,
    bytes: bytes.length,
    exports: Object.keys(pkg.exports),
    dependencies: pkg.dependencies || {},
    peers: pkg.peerDependencies || {},
  }
})

export const releases = dependencyOrder(archives)
assert.equal(releases.length, 14)
writeFileSync('artifacts/release.json', JSON.stringify(releases, null, 2) + '\n')
writeFileSync('artifacts/SHA256SUMS', releases.map((p) => p.sha256 + '  ' + p.archive + '\n').join(''))
console.log('Verified', releases.length, 'distinct package archives')

if (process.argv.includes('--registry')) {
  for (const pkg of releases) {
    await verifyPublished(pkg)
    console.log('Verified npm', pkg.tag, 'and downloaded bytes', pkg.name, pkg.version)
  }
}
