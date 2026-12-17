import * as current from '@quarkstore/db'
import { nativeClient } from './native-client.js'
import { client } from './phone-timings.js'

// Balanced four-way crossover. A pass changes every value, including when
// the group of four comes before the four independent transactions.
const orders = [
  [0, 1, 3, 2],
  [1, 2, 0, 3],
  [2, 3, 1, 0],
  [3, 0, 2, 1],
]
const metrics = ['put', 'update', 'putFour', 'updateFour']
export async function compareCommits(id, before, pairs = 24) {
  const names = ['native', 'tracked', 'quark', 'previous']
  const samples = Object.fromEntries(
    metrics.map((m) => [m, Object.fromEntries(names.map((k) => [k, []]))]),
  )
  const clients = []
  const name = 'qs-cost-' + id + '-'
  const row = (i, n) => ({ id: String(i), status: 'open', n })
  const seed = Array.from({ length: 5 }, (_, i) => row(i, 0))
  let revision = 0,
    title = 0,
    count = 0
  try {
    for (const label of names) {
      const db =
        label === 'quark' || label === 'previous'
          ? client(label === 'quark' ? current : before, name + label)
          : nativeClient(name + label, label === 'tracked')
      clients.push(db)
      await db.open()
      await db.put(seed)
    }
    revision++
    for (let pass = 0; pass < pairs + 4; pass++) {
      for (const position of orders[pass % 4]) {
        const metric = metrics[position]
        const writing = position % 2 === 0
        if (writing) title++
        else count += 4
        const values = writing ? [1, 2, 3, 4].map((i) => row(i, title)) : null
        for (const ix of orders[(pass + position) % 4]) {
          const db = clients[ix]
          const start = performance.now()
          if (metric === 'put') for (const value of values) await db.putOne(value)
          else if (metric === 'update') for (let j = 0; j < 4; j++) await db.update()
          else if (metric === 'putFour') await (db.putFour ?? db.put)(values)
          else await db.updateFour()
          const ms = (performance.now() - start) / 4
          if (pass >= 4) samples[metric][names[ix]].push(+ms.toFixed(5))
        }
        revision += position < 2 ? 4 : 1
      }
    }
    for (const [i, db] of clients.entries()) {
      const records = await db.many(seed.map((r) => r.id))
      if (
        records.length !== 5 ||
        records.some((r, j) => r?.n !== (j ? title : count) || r.id !== String(j))
      )
        throw Error('Incorrect final row in ' + names[i])
      const stored = await db.revision()
      if (stored !== (i === 0 ? undefined : revision))
        throw Error('Incorrect revision in ' + names[i] + ': ' + stored)
    }
    return { samples, pairs, revision, count, broadcast: typeof BroadcastChannel !== 'undefined' }
  } finally {
    for (const db of clients) db.close()
  }
}
