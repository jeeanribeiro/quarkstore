import * as current from '@quarkstore/db'
import * as previous from 'quarkstore-before'
import Dexie from 'dexie'

const tasks = (api, name) =>
  api.database(name, {
    version: 1,
    tables: {
      tasks: api.table().primaryKey('id').index('status').index(['project', 'status', 'updated']),
    },
  })
const orders = [
  [0, 1, 2],
  [2, 1, 0],
  [1, 2, 0],
  [0, 2, 1],
  [2, 0, 1],
  [1, 0, 2],
]
const labels = ['quark', 'previous', 'dexie']

export async function bench(size, pairs) {
  const dexie = new Dexie('dexie')
  dexie.version(1).stores({ tasks: 'id,status,[project+status+updated]' })
  const stores = [tasks(current, 'quark'), tasks(previous, 'previous'), dexie]
  const rows = Array.from({ length: size }, (_, id) => ({
    id,
    project: 'studio',
    status: 'open',
    updated: id,
    title: 'Task ' + id,
  }))
  const samples = {},
    repeat = {}
  if (size < 150) throw Error('Use at least 150 records')
  try {
    for (const db of stores) await db.tasks.bulkPut(rows)
    const batch = rows.slice(0, 150)
    const operations = {
      put: (table, _, title) => table.put({ ...rows[1], title }),
      updateChanged: (table, isDexie, title) =>
        isDexie ? table.update(1, { title }) : table.update(1, (r) => ({ ...r, title })),
      updateSame: (table, isDexie) =>
        isDexie
          ? table.update(1, { title: 'Same' })
          : table.update(1, (r) => ({ ...r, title: 'Same' })),
      increment: (table, isDexie) =>
        isDexie
          ? table.update(1, (r) => {
              r.updated++
            })
          : table.update(1, (r) => ({ ...r, updated: r.updated + 1 })),
      bulk150: (table) => table.bulkPut(batch),
    }
    const warm = 4
    for (const [name, fn] of Object.entries(operations)) {
      if (process.env.UPDATES_ONLY && name === 'bulk150') continue
      // Average four independent, fully committed transactions per timing so
      // that a single sub-millisecond timer tick cannot dominate a pair.
      const count = (repeat[name] = name === 'bulk150' ? 1 : 4)
      const series = (samples[name] = Object.fromEntries(labels.map((k) => [k, []])))
      for (let i = -warm; i < pairs; i++) {
        for (const j of orders[(i + 6) % 6]) {
          const table = stores[j].tasks,
            t = performance.now()
          for (let k = 0; k < count; k++) await fn(table, j === 2, i + '-' + k)
          const elapsed = performance.now() - t
          if (i >= 0) series[labels[j]].push(elapsed / count)
        }
      }
      for (const db of stores) {
        const value = await db.tasks.get(1)
        const title =
          name === 'updateChanged' || name === 'put'
            ? pairs - 1 + '-' + (count - 1)
            : name === 'bulk150'
              ? 'Task 1'
              : 'Same'
        const updated = name === 'increment' ? 1 + count * (pairs + warm) : 1
        if (value.title !== title || value.updated !== updated) throw Error(db.name + ' failed ' + name)
      }
    }
    return { size, repeat, samples }
  } finally {
    for (const db of stores) db.close()
  }
}
