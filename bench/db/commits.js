import * as previous from 'quarkstore-before'
import { compareCommits } from './commit-cost.js'

export async function bench(size, pairs) {
  if (size !== 5) throw Error('Commit comparisons use a five-row working set')
  return { size, ...(await compareCommits('desktop', previous, pairs)) }
}
