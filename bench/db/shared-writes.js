import * as current from '@quarkstore/db'
import { client } from './phone-timings.js'
import { nativeClient } from './native-client.js'

// Share the physical file and indexes across implementations. Each provider
// retains its own two connections. Rotate position and predecessor each pass.
const orders = [
  [0, 1, 3, 2],
  [1, 2, 0, 3],
  [2, 3, 1, 0],
  [3, 0, 2, 1],
]
export async function compareWriters(id, previous, pairs = 24) {
  const name = 'qs-writers-' + id
  const labels = ['quark', 'previous', 'native', 'tracked']
  const metrics = ['put', 'update', 'alternate', 'mixed']
  const series = () =>
    Object.fromEntries(metrics.map((m) => [m, Object.fromEntries(labels.map((k) => [k, []]))]))
  const samples = series(),
    individual = series()
  const marks = new Float64Array(4)
  const clients = []
  const rows = Array.from({ length: 150 }, (_, n) => ({ id: String(n), status: 'open', n }))
  let next = 150
  try {
    for (const label of labels) {
      const make = () =>
        label === 'native' || label === 'tracked'
          ? nativeClient(name, label === 'tracked')
          : client(label === 'quark' ? current : previous, name)
      const pair = [make(), make()]
      clients.push(pair)
      for (const db of pair) await db.open()
    }
    await clients[0][0].put(rows)
    for (let pass = 0; pass < pairs + 4; pass++) {
      for (let step = 0; step < metrics.length; step++) {
        const metric = metrics[(pass + step) % 4]
        for (const index of orders[(pass + metrics.indexOf(metric)) % 4]) {
          const pair = clients[index]
          const put = (db) => db.putOne({ id: '20', status: 'open', n: next++ })
          // The other three providers may have changed the revision. Synchronize
          // outside the measurement, ending on the opposite writer for alternation.
          const alternate = metric === 'alternate' || metric === 'mixed'
          await put(pair[alternate ? 1 : 0])
          const start = performance.now()
          for (let j = 0; j < 4; j++) {
            const db = pair[alternate ? j % 2 : 0]
            if (metric === 'update' || (metric === 'mixed' && j % 2 === 0)) await db.update()
            else await put(db)
            marks[j] = performance.now()
          }
          if (pass >= 4) {
            // Keep each commit, not just its contribution to the four-call average.
            // Format and allocate only after the last measured completion.
            const label = labels[index]
            samples[metric][label].push(+((marks[3] - start) / 4).toFixed(5))
            for (let j = 0; j < 4; j++)
              individual[metric][label].push(+(marks[j] - (j ? marks[j - 1] : start)).toFixed(5))
          }
        }
      }
    }
    const revision = 1 + (pairs + 4) * 4 * 3 * 5
    const count = (pairs + 4) * 4 * 6
    for (const db of clients.flat()) {
      if (
        (await db.revision()) !== revision ||
        (await db.get('0')).n !== count ||
        (await db.get('20')).n !== next - 1
      )
        throw Error('Shared file verification failed')
    }
    return {
      pairs,
      samples,
      individual,
      revision,
      count,
      broadcast: typeof BroadcastChannel !== 'undefined',
    }
  } finally {
    for (const db of clients.flat()) db.close()
  }
}
