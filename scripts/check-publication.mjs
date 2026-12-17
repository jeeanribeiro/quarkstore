import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { metadata, npm, scoped, platform } from './packages.mjs'

// This command is always a dry run. No branch, tag or environment variable enables publishing.
for (const id of ['quarkstore', ...scoped, ...platform, 'wasm']) {
  const { archive } = metadata(id)
  const file = resolve('artifacts', archive)
  const digest = createHash('sha256').update(readFileSync(file)).digest('hex')
  assert.equal(readFileSync(file + '.sha256', 'utf8').trimEnd(), digest + '  ' + archive)
  console.log('Checking', archive)
  npm([
    'publish',
    file,
    '--dry-run',
    '--tag',
    'latest',
    '--access',
    'public',
    '--ignore-scripts',
    '--registry=https://registry.npmjs.org/',
  ])
}
