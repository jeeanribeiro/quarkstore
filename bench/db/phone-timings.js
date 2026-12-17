import * as current from '@quarkstore/db'
import { nativeClient } from './native-client.js'

const now = () => performance.now()
const samples = () => ({
  open: [],
  reopen: [],
  insert150: [],
  total150: [],
  replace150: [],
  update: [],
  singlePut: [],
  singleGet: [],
  dense: [],
  sparse: [],
  page50: [],
})

export function client(api, name) {
  const db = api.database(name, {
    version: 1,
    tables: { items: api.table().primaryKey('id').index('status').index(['status', 'n']) },
  })
  const query = db.items.where({ status: 'open' }).orderBy('n', 'desc').limit(50)
  return {
    open: () => db.open(),
    reopen: () => {
      db.close()
      return db.open()
    },
    put: (rows) => db.items.bulkPut(rows),
    putOne: (row) => db.items.put(row),
    revision: () => db.metadata('revision'),
    putFour: (rows) =>
      db.transaction(['items'], (t) => {
        for (const row of rows) t.items.put(row)
      }),
    updateFour: () =>
      db.transaction(['items'], (t) => {
        for (let i = 0; i < 4; i++) t.items.update('0', (row) => ({ ...row, n: row.n + 1 }))
      }),
    many: (keys) => db.items.getMany(keys),
    update: () => db.items.update('0', (row) => ({ ...row, n: row.n + 1 })),
    page: () => query.page(),
    get: (key) => db.items.get(key),
    close: () => {
      db.close()
      indexedDB.deleteDatabase(name)
    },
  }
}

export async function profile(id, rows, baseline) {
  const before = baseline && (await import(new URL('./before.js', location.href).href))
  const series = { current: samples(), native: samples() }
  if (before) series.previous = samples()
  // Rotate every ordering, balancing both position and the preceding provider.
  const labels = Object.keys(series)
  const order = (i) => {
    const j = i % labels.length
    const rotated = [...labels.slice(j), ...labels.slice(0, j)]
    return before && i % 6 >= 3 ? rotated.reverse() : rotated
  }
  const round = (ms) => Math.round(ms * 100) / 100
  const api = { current, previous: before }
  const dense = Array.from({ length: 24 }, (_, i) => String(i)),
    sparse = dense.map((k) => String(Number(k) * 6))
  // Use a fresh file per provider and trial. Time opening separately from writing.
  for (let i = 0; i < 6; i++) {
    const clients = {}
    try {
      for (const label of order(i)) {
        const name = 'qs-test-' + id + '-' + i + '-' + label
        const db = (clients[label] = label === 'native' ? nativeClient(name) : client(api[label], name))
        const data = series[label],
          start = now()
        await db.open()
        const ready = now()
        await db.put(rows)
        const end = now()
        data.open.push(round(ready - start))
        data.insert150.push(round(end - ready))
        data.total150.push(round(end - start))
        if ((await db.get('149'))?.n !== 149) throw Error(label + ' insert mismatch')
      }
      // Each fresh file gets an untimed pass. Rotate the operations as well as
      // the clients so dense reads do not always pay for a preceding write.
      // The same operation order applies to every provider within each block.
      const sequence = ['update', 'singlePut', 'dense', 'sparse', 'singleGet', 'page50']
      for (let j = -1; j < 4; j++) {
        const roundIndex = i * 4 + j
        const offset = (roundIndex + sequence.length) % sequence.length
        const operations = sequence.slice(offset).concat(sequence.slice(0, offset))
        if (roundIndex % 12 >= 6) operations.reverse()
        for (const label of order(j === -1 ? i : roundIndex)) {
          const db = clients[label],
            data = series[label]
          let t = now()
          await db.put(rows)
          if (j >= 0) data.replace150.push(round(now() - t))
          for (const metric of operations) {
            if (metric === 'dense' || metric === 'sparse') {
              const keys = metric === 'dense' ? dense : sparse
              t = now()
              const records = await db.many(keys)
              if (j >= 0) data[metric].push(round(now() - t))
              if (
                records.length !== keys.length ||
                records.some((row, index) => row?.id !== keys[index])
              )
                throw Error(metric + ' mismatch')
            } else if (metric === 'page50') {
              t = now()
              const page = await db.page()
              if (j >= 0) data.page50.push(round(now() - t))
              if (
                page.rows.length !== 50 ||
                page.rows.some((r, k) => r.n !== 149 - k || r.id !== String(149 - k)) ||
                page.cursor?.primaryKey !== '100' ||
                page.cursor.key[0] !== 'open' ||
                page.cursor.key[1] !== 100
              )
                throw Error(label + ' pagination mismatch')
            } else {
              let last
              t = now()
              if (metric === 'update') {
                for (let n = 0; n < 4; n++) await db.update()
              } else if (metric === 'singlePut') {
                for (let n = 0; n < 4; n++) await db.putOne({ ...rows[20], n: 21 + n })
              } else {
                for (let n = 0; n < 4; n++) last = await db.get('149')
              }
              if (j >= 0) data[metric].push(round((now() - t) / 4))
              if (metric === 'singleGet' && last?.n !== 149) throw Error(label + ' get mismatch')
            }
          }
          if ((await db.get('0')).n !== 4 || (await db.get('20')).n !== 24)
            throw Error(label + ' commit mismatch')
        }
      }
      for (const label of order(i)) {
        const db = clients[label],
          start = now()
        await db.reopen()
        series[label].reopen.push(round(now() - start))
        if ((await db.get('20'))?.n !== 24) throw Error(label + ' reopen mismatch')
      }
    } finally {
      for (const db of Object.values(clients)) db.close()
    }
  }
  return { protocol: 3, baseline, series }
}
