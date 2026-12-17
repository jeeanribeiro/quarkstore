import Dexie from 'dexie'
import Modern from '@quarkstore/dexie'
import { database, table } from '@quarkstore/db'

// All four providers read the same physical records. This removes differences
// in data placement, initial seeding and cache pressure between databases.
export async function bench(size, pairs) {
  if (size < 100) throw Error('Expected at least 100 records')
  const name = 'read-control-' + size
  const db = database(name, {
    version: 1,
    tables: {
      tasks: table().primaryKey('id').index('status').index(['project', 'status', 'updated']),
    },
  })
  const dexie = new Dexie(name),
    adapter = new Modern(name)
  try {
    const raw = await db.open()
    for (let start = 0; start < size; start += 2000) {
      const rows = Array.from({ length: Math.min(size - start, 2000) }, (_, offset) => {
        const id = start + offset
        return {
          id,
          project: 'studio',
          status: id % 3 ? 'open' : 'done',
          updated: id,
          title: 'Task ' + id,
        }
      })
      await db.tasks.bulkPut(rows)
    }
    await dexie.open()
    await adapter.open()
    const original = dexie.table('tasks'),
      compatible = adapter.table('tasks')
    function native(keys) {
      return new Promise((resolve, reject) => {
        const tx = raw.transaction('tasks')
        const store = tx.objectStore('tasks')
        const requests = keys.map((k) => store.get(k))
        tx.onabort = () => reject(tx.error)
        tx.oncomplete = () => resolve(requests.map((r) => r.result))
      })
    }
    function request(read) {
      return new Promise((resolve, reject) => {
        const tx = raw.transaction('tasks')
        const result = read(tx.objectStore('tasks'))
        tx.onabort = () => reject(tx.error)
        tx.oncomplete = () => resolve(result.result)
      })
    }
    const count = Array.from({ length: 50 }, (_, i) => i)
    const open = count.map((i) => Math.floor(i / 2) * 3 + 1 + (i % 2))
    const expected = {
      sparse: count.map((i) => Math.floor((i * size) / 50)),
      dense: count,
      range: count.map((i) => i + 5),
      page: count.map((i) => i + 50),
      index: open,
      compound: open,
    }
    const dexieReads = (s) => ({
      sparse: (keys) => s.bulkGet(keys),
      dense: (keys) => s.bulkGet(keys),
      range: () => s.where('id').between(5, 55).toArray(),
      page: () => s.where('id').above(49).limit(50).toArray(),
      index: () => s.where('status').equals('open').limit(50).toArray(),
      compound: () =>
        s
          .where('[project+status+updated]')
          .between(['studio', 'open', 0], ['studio', 'open', Infinity])
          .limit(50)
          .toArray(),
    })
    const readers = {
      quark: {
        sparse: (keys) => db.tasks.getMany(keys),
        dense: (keys) => db.tasks.getMany(keys),
        range: () => db.tasks.between('id', 5, 55, { openHigh: true }).toArray(),
        page: () => db.tasks.between('id', 49, undefined, { openLow: true }).limit(50).toArray(),
        index: () => db.tasks.where({ status: 'open' }).limit(50).toArray(),
        compound: () =>
          db.tasks.where({ project: 'studio', status: 'open' }).orderBy('updated').limit(50).toArray(),
      },
      dexie: dexieReads(original),
      adapter: dexieReads(compatible),
      native: {
        sparse: native,
        dense: native,
        range: () => request((s) => s.getAll(IDBKeyRange.bound(5, 55, false, true))),
        page: () => request((s) => s.getAll(IDBKeyRange.lowerBound(49, true), 50)),
        index: () => request((s) => s.index('status').getAll('open', 50)),
        compound: () =>
          request((s) =>
            s
              .index('project+status+updated')
              .getAll(IDBKeyRange.bound(['studio', 'open', 0], ['studio', 'open', Infinity]), 50),
          ),
      },
    }
    const names = Object.keys(readers)
    const samples = {}
    for (const [op, keys] of Object.entries(expected)) {
      const series = (samples[op] = Object.fromEntries(names.map((k) => [k, []])))
      for (let i = -8; i < pairs; i++) {
        const round = i + 8
        const offset = round % names.length
        const order = [...names.slice(offset), ...names.slice(0, offset)]
        if (Math.floor(round / names.length) % 2) order.reverse()
        for (const name of order) {
          const before = performance.now()
          const rows = await readers[name][op](keys)
          const ms = performance.now() - before
          if (rows.length !== keys.length || rows.some((row, i) => row?.id !== keys[i]))
            throw Error(name + ' returned incorrect rows')
          if (i >= 0) series[name].push(Math.max(0.001, ms))
        }
      }
    }
    return { size, samples, sharedTable: true }
  } finally {
    dexie.close()
    adapter.close()
    db.close()
  }
}
