import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { metadata, npm, scoped, platform } from './packages.mjs'
import { formatPlan, packageTag, publicationPlan, registry, strictRelease } from './release-plan.mjs'

// This command is always a dry run. No branch, tag or environment variable enables publishing.
const releases = JSON.parse(readFileSync('artifacts/release.json', 'utf8'))
assert.equal(releases.length, 14)
for (const id of [...platform, ...scoped, 'wasm', 'quarkstore']) {
  const { archive, pkg } = metadata(id)
  const entry = releases.find((p) => p.name === pkg.name)
  assert.equal(entry?.version, pkg.version, pkg.name)
  assert.equal(entry.archive, archive, pkg.name)
  assert.equal(entry.tag, packageTag(pkg), pkg.name)
  assert.deepEqual(entry.dependencies, pkg.dependencies || {}, pkg.name)
  const file = resolve('artifacts', archive)
  const bytes = readFileSync(file)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256, archive)
  assert.equal(
    'sha512-' + createHash('sha512').update(bytes).digest('base64'),
    entry.integrity,
    archive,
  )
  assert.equal(readFileSync(file + '.sha256', 'utf8').trimEnd(), entry.sha256 + '  ' + archive)
}

const plan = await publicationPlan(releases, { strict: strictRelease() })
for (const { archive, tag } of plan.publish) {
  console.log('Checking', archive, '--tag', tag)
  npm([
    'publish',
    resolve('artifacts', archive),
    '--dry-run',
    '--tag',
    tag,
    '--access',
    'public',
    '--ignore-scripts',
    '--registry=' + registry,
    '--@quarkstore:registry=' + registry,
  ])
}
console.log(formatPlan(plan))
