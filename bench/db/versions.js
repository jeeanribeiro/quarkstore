// The DB of the working tree, the DB of an earlier revision and Dexie do the same work.
import * as current from '@quarkstore/db'
import * as previous from 'quarkstore-before'
import Dexie from 'dexie'

const row = (id) => ({
  id,
  project: 'studio',
  status: id % 3 ? 'open' : 'done',
  updated: id,
  title: 'Task ' + id,
})
const quark = ({ database, table: define }) => {
  return (name) => {
    const db = database(name, {
      version: 1,
      tables: {
        tasks: define().primaryKey('id').index('status').index(['project', 'status', 'updated']),
      },
    })
    const table = db.tasks
    return {
      db,
      table,
      many: (keys) => table.getMany(keys),
      range: () => table.between('id', 5, 55, { openHigh: true }).toArray(),
      page: () => table.between('id', 49, undefined, { openLow: true }).limit(50).toArray(),
      index: () => table.where({ status: 'open' }).limit(50).toArray(),
      compound: () =>
        table.where({ project: 'studio', status: 'open' }).orderBy('updated').limit(50).toArray(),
      callback: (id, title) => table.update(id, (task) => ({ ...task, title })),
      transaction: (work) => db.transaction(['tasks'], (tx) => work(tx.tasks)),
    }
  }
}
const dexie = (name) => {
  const db = new Dexie(name)
  db.version(1).stores({ tasks: 'id,status,[project+status+updated]' })
  const table = db.tasks
  return {
    db,
    table,
    many: (keys) => table.bulkGet(keys),
    range: () => table.where('id').between(5, 55).toArray(),
    page: () => table.where('id').above(49).limit(50).toArray(),
    index: () => table.where('status').equals('open').limit(50).toArray(),
    compound: () =>
      table
        .where('[project+status+updated]')
        .between(['studio', 'open', 0], ['studio', 'open', Infinity])
        .limit(50)
        .toArray(),
    callback: (id, title) =>
      table.update(id, (task) => {
        task.title = title
      }),
    transaction: (work) => db.transaction('rw', table, () => work(table)),
  }
}
const engines = { quark: quark(current), dexie, previous: quark(previous) }

// Chromium reads the database that was filled last more slowly, by up to 10%. The runner calls
// this once for each order, on an origin of its own, and joins both halves.
export async function bench(size, pairs, reverse) {
  if (size < 60 || pairs % 2) throw Error('Use 60 records or more and an even number of pairs')
  const batch = Array.from({ length: 50 }, (_, id) => row(id))
  const dense = batch.map(({ id }) => id),
    sparse = dense.map((id) => Math.floor((id * size) / 50))
  const operations = {
    single: ({ table }) => table.get(19),
    sparse: ({ many }) => many(sparse),
    dense: ({ many }) => many(dense),
    range: ({ range }) => range(),
    page: ({ page }) => page(),
    index: ({ index }) => index(),
    compound: ({ compound }) => compound(),
    put: ({ table }) => table.put(row(1)),
    putDelete: async ({ table }, i) => {
      await table.put(row(size + 5 + i))
      await table.delete(size + 5 + i)
    },
    bulkFive: ({ table }) => table.bulkPut(batch.slice(0, 5)),
    bulk: ({ table }) => table.bulkPut(batch),
    update: ({ table }) => table.update(6, { title: 'Same' }),
    updateChanged: ({ table }, i) => table.update(7, { title: 'Changed ' + i }),
    callback: ({ callback }, i) => callback(8, 'Changed ' + i),
    transaction: ({ transaction }, i) =>
      transaction(async (table) => {
        const tasks = [await table.get(9), await table.get(10)]
        for (const task of tasks) await table.put({ ...task, title: 'Moved ' + i })
      }),
    putFour: ({ transaction }) =>
      transaction(async (table) => {
        for (const task of batch.slice(20, 24)) table.put(task)
      }),
  }
  const samples = {},
    count = pairs / 2,
    stores = {}
  // Dexie stays between the two versions.
  const names = reverse ? Object.keys(engines).reverse() : Object.keys(engines)
  for (const name of names) {
    stores[name] = engines[name](name)
    await stores[name].table.bulkPut(Array.from({ length: size }, (_, id) => row(id)))
  }
  for (const [operation, work] of Object.entries(operations)) {
    const series = (samples[operation] = Object.fromEntries(names.map((name) => [name, []])))
    for (let i = -2; i < count; i++)
      for (const name of i % 2 ? names.toReversed() : names) {
        const started = performance.now()
        await work(stores[name], i)
        const elapsed = Math.max(0.001, performance.now() - started)
        if (i >= 0) series[name].push(elapsed)
      }
  }
  const last = count - 1,
    expected = [
      'Task 1',
      'Same',
      'Changed ' + last,
      'Changed ' + last,
      'Moved ' + last,
      'Moved ' + last,
    ]
  for (const [name, { db, table, many }] of Object.entries(stores)) {
    const found = (await many([1, 6, 7, 8, 9, 10])).map(({ title }) => title)
    if (found.join() !== expected.join() || (await table.count()) !== size)
      throw Error(name + ' has the wrong rows')
    db.close()
  }
  return { size, samples }
}
