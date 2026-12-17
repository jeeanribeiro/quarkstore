import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

// Use the same source for the two-device comparison and the desktop A/B run.
const path = process.env.BASELINE_TS
const source = path ? readFileSync(path, 'utf8') : undefined
export const baseline = source
  ? 'sha256-' + createHash('sha256').update(source).digest('hex')
  : '0425ba62ca82159b7276b3120034ee32d2f13ae3'
export function previousSource(reactive = false) {
  if (reactive) {
    if (source) {
      if (!process.env.BASELINE_LIVE_TS) throw Error('Set BASELINE_LIVE_TS with BASELINE_TS')
      return readFileSync(process.env.BASELINE_LIVE_TS, 'utf8')
    }
    return execFileSync('git', ['show', baseline + ':packages/reactive/src/index.ts'], {
      encoding: 'utf8',
    })
  }
  if (source) return source
  return execFileSync('git', ['show', baseline + ':packages/db/src/index.ts'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}
