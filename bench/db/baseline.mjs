import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { flat, sources } from './source.mjs'

// Use the same source for the two-device comparison and the desktop A/B run.
const { BASELINE_TS: db, BASELINE_LIVE_TS: live } = process.env
const commit = process.env.BASELINE_REF || '0425ba62ca82159b7276b3120034ee32d2f13ae3'
// The digest covers a saved entry file and those that it imports.
function digest(entry) {
  const files = new Set([resolve(entry)]),
    hash = createHash('sha256')
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    hash.update(text)
    for (const [, name] of text.matchAll(/ from '\.\/([\w-]+)\.js'/g))
      files.add(resolve(dirname(file), name + '.ts'))
  }
  return hash.digest('hex')
}
export const baseline = db ? 'sha256-' + digest(db) : commit
// The previous DB, or its live queries, as one module.
export function previousSource(reactive = false) {
  if (reactive && db && !live) throw Error('Set BASELINE_LIVE_TS with BASELINE_TS')
  const files = {
    '@quarkstore/db': db || 'packages/db/src/index.ts',
    '@quarkstore/reactive': live || 'packages/reactive/src/index.ts',
  }
  return flat('@quarkstore/' + (reactive ? 'reactive' : 'db'), [
    sources(files, db ? undefined : commit),
  ])
}
