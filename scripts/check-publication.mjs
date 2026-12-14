import { resolve } from 'node:path'
import { metadata, npm, scoped } from './packages.mjs'

// This command is always a dry run. No branch, tag or environment variable enables publishing.
for (const id of ['quarkstore', ...scoped]) {
  const { archive } = metadata(id)
  console.log('Checking', archive)
  npm([
    'publish',
    resolve('artifacts', archive),
    '--dry-run',
    '--tag',
    'next',
    '--access',
    'public',
    '--ignore-scripts',
    '--registry=https://registry.npmjs.org/',
  ])
}
