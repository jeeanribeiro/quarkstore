import Dexie from 'dexie'
import Modern from '@quarkstore/dexie'
import { database, table } from '@quarkstore/db'
import { live } from '@quarkstore/reactive'
import { createIndexedDB, createCollection, indexedDBCollectionOptions } from '@tanstack/db'
import localforage from 'localforage'
import compatible from '@quarkstore/localforage'
import * as kv from 'idb-keyval'
import * as fast from '@quarkstore/idb-keyval'
const time = () => performance.now()
const run = async (fn) => {
  const t = time()
  await fn()
  return Math.max(0.001, time() - t)
}
const row = (id) => ({
  id,
  project: 'studio',
  status: id % 3 ? 'open' : 'done',
  updated: id,
  title: 'Task ' + id,
})
const schema = () => table().primaryKey('id').index('status').index(['project', 'status', 'updated'])
const native = (name) =>
  new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1)
    req.onupgradeneeded = () => {
      const s = req.result.createObjectStore('tasks', { keyPath: 'id' })
      s.createIndex('status', 'status')
      s.createIndex('compound', ['project', 'status', 'updated'])
    }
    req.onerror = () => reject(req.error)
    req.onsuccess = () => resolve(req.result)
  })
const tx = (db, fn, write = false) =>
  new Promise((resolve, reject) => {
    const t = db.transaction('tasks', write ? 'readwrite' : 'readonly')
    const r = fn(t.objectStore('tasks'))
    t.onabort = () => reject(t.error)
    t.oncomplete = () => resolve(r?.result)
  })
async function engines(size) {
  const result = {}
  for (const [id, Class] of [
    ['dexie', Dexie],
    ['adapter', Modern],
  ]) {
    const db = new Class(id + size)
    db.version(1).stores({ tasks: 'id,status,[project+status+updated]' })
    const s = db.tasks
    result[id] = {
      open: () => db.open(),
      close: () => db.close(),
      put: (v) => s.put(v),
      bulk: (v) => s.bulkPut(v),
      get: (k) => s.get(k),
      many: (k) => s.bulkGet(k),
      update: (k, title) => s.update(k, { title }),
      range: () => s.where('id').between(5, 55).toArray(),
      index: () => s.where('status').equals('open').limit(50).toArray(),
      compound: () =>
        s
          .where('[project+status+updated]')
          .between(['studio', 'open', 0], ['studio', 'open', Infinity])
          .limit(50)
          .toArray(),
      page: () => s.where('id').above(49).limit(50).toArray(),
    }
  }
  const db = database('quark' + size, { version: 1, tables: { tasks: schema() } }),
    s = db.tasks
  result.quark = {
    open: () => db.open(),
    close: () => db.close(),
    put: (v) => s.put(v),
    bulk: (v) => s.bulkPut(v),
    get: (k) => s.get(k),
    many: (k) => s.getMany(k),
    update: (k, title) => s.update(k, (r) => ({ ...r, title })),
    range: () => s.between('id', 5, 55, { openHigh: true }).toArray(),
    index: () => s.where({ status: 'open' }).limit(50).toArray(),
    compound: () =>
      s.where({ project: 'studio', status: 'open' }).orderBy('updated').limit(50).toArray(),
    page: () => s.between('id', 49, undefined, { openLow: true }).limit(50).toArray(),
  }
  let raw
  result.native = {
    open: async () => {
      raw = await native('native' + size)
    },
    close: () => raw.close(),
    put: (v) => tx(raw, (s) => s.put(v), true),
    bulk: (v) => tx(raw, (s) => v.forEach((row) => s.put(row)), true),
    get: (k) => tx(raw, (s) => s.get(k)),
    many: (keys) =>
      tx(raw, (s) => {
        const pending = keys.map((key) => s.get(key))
        return {
          get result() {
            return pending.map((request) => request.result)
          },
        }
      }),
    update: (k, title) =>
      tx(
        raw,
        (s) => {
          const r = s.get(k)
          r.onsuccess = () => {
            if (r.result.title !== title) s.put({ ...r.result, title })
          }
        },
        true,
      ),
    range: () => tx(raw, (s) => s.getAll(IDBKeyRange.bound(5, 55, false, true))),
    index: () => tx(raw, (s) => s.index('status').getAll('open', 50)),
    compound: () =>
      tx(raw, (s) =>
        s
          .index('compound')
          .getAll(IDBKeyRange.bound(['studio', 'open', 0], ['studio', 'open', Infinity]), 50),
      ),
    page: () => tx(raw, (s) => s.getAll(IDBKeyRange.lowerBound(49, true), 50)),
  }
  return result
}
async function measure(engines, operations, pairs) {
  const samples = {}
  for (const [name, work] of Object.entries(operations)) {
    const names = Object.keys(engines),
      series = Object.fromEntries(names.map((n) => [n, []]))
    for (let i = -2; i < pairs; i++) {
      const order = i % 2 ? [...names].reverse() : names
      for (const id of order) {
        const elapsed = await run(() => work(engines[id], i))
        if (i >= 0) series[id].push(elapsed)
      }
    }
    samples[name] = series
  }
  return samples
}
export async function bench(size, pairs) {
  const all = await engines(size),
    start = {},
    memory = () => performance.memory?.usedJSHeapSize ?? null
  for (const [id, db] of Object.entries(all)) {
    const before = memory()
    const cold = await run(db.open)
    const seed = await run(async () => {
      for (let i = 0; i < size; i += 2000)
        await db.bulk(Array.from({ length: Math.min(size - i, 2000) }, (_, k) => row(i + k)))
    })
    db.close()
    const warm = await run(db.open)
    start[id] = { cold, warm, seed, before, after: memory() }
    if ((await db.get(size - 1)).id !== size - 1) throw Error(id + ' record mismatch')
    const multiple = await db.many([3, 0, 3, size + 1])
    if (
      multiple.length !== 4 ||
      multiple[0]?.id !== 3 ||
      multiple[1]?.id !== 0 ||
      multiple[2]?.id !== 3 ||
      multiple[3] !== undefined
    )
      throw Error(id + ' multi-get mismatch')
    for (const method of ['compound', 'index', 'range', 'page'])
      if ((await db[method]()).length !== 50) throw Error(id + ' ' + method)
  }
  const batch = Array.from({ length: 50 }, (_, k) => row(k))
  const sparse = batch.map((_, i) => Math.floor((i * size) / 50)),
    dense = batch.map((x) => x.id)
  const samples = await measure(
    all,
    {
      single: (db) => db.get(19),
      sparse: (db) => db.many(sparse),
      dense: (db) => db.many(dense),
      range: (db) => db.range(),
      page: (db) => db.page(),
      index: (db) => db.index(),
      compound: (db) => db.compound(),
      put: (db) => db.put(row(1)),
      bulk: (db) => db.bulk(batch),
      update: (db) => db.update(2, 'Changed'),
      updateChanged: (db, i) => db.update(3, 'Changed ' + i),
    },
    pairs,
  )
  for (const [id, db] of Object.entries(all)) {
    if ((await db.get(2)).title !== 'Changed' || (await db.get(3)).title !== 'Changed ' + (pairs - 1))
      throw Error(id + ' update mismatch')
    start[id].end = memory()
    db.close()
  }
  return { size, start, samples }
}
export async function extras(pairs) {
  const stores = {}
  for (const [name, lib] of [
    ['idb-keyval', kv],
    ['compatibleKV', fast],
  ]) {
    const store = lib.createStore(name, 'items')
    stores[name] = { set: (v) => lib.set('key', v, store), get: () => lib.get('key', store) }
  }
  for (const [name, lib] of [
    ['localForage', localforage],
    ['compatibleLF', compatible],
  ]) {
    const store = lib.createInstance({ name, driver: lib.INDEXEDDB })
    stores[name] = { set: (v) => store.setItem('key', v), get: () => store.getItem('key') }
  }
  const data = {
    object: row(1),
    document: { ...row(1), sections: Array.from({ length: 20 }, (_, i) => row(i)) },
    text: 'a'.repeat(1024 * 64),
  }
  for (const size of [1024, 65536, 1048576, 10485760])
    data['bytes' + size] = new Uint8Array(size).fill(13)
  const kvSamples = {}
  for (const [key, value] of Object.entries(data)) {
    if (value.byteLength >= (await navigator.storage?.estimate?.())?.quota / 12) continue
    Object.assign(
      kvSamples,
      await measure(
        stores,
        {
          [key]: async (s) => {
            await s.set(value)
            await s.get()
          },
        },
        value.byteLength >= 1048576 ? Math.min(5, pairs) : pairs,
      ),
    )
  }
  const db = database('observable', { version: 1, tables: { tasks: schema() } })
  await db.tasks.bulkPut(Array.from({ length: 100 }, (_, i) => row(i)))
  const q = live(db.tasks.where({ status: 'open' }).limit(50))
  const top = [],
    listeners = Array.from({ length: 10 }, () => q.subscribe((rows) => top.push(rows.length)))
  while (!top.length) await new Promise((r) => setTimeout(r, 5))
  const reactive = await measure(
    { quark: db.tasks },
    { irrelevant: (t) => t.put(row(0)), relevant: (t) => t.put({ ...row(1), title: 'edited' }) },
    pairs,
  )
  for (const s of listeners) s.unsubscribe()
  if (top.some((n) => n !== 50)) throw Error('Short page')
  db.close()
  const tan = await createIndexedDB({ name: 'tan', version: 1, stores: ['tasks'] })
  const collection = createCollection(
    indexedDBCollectionOptions({ db: tan, name: 'tasks', getKey: (r) => r.id }),
  )
  await collection.preload()
  const quark = database('comparison', { version: 1, tables: { tasks: schema() } })
  const durable = await measure(
    {
      tanstack: (rows) => collection.insert(rows).when('settled'),
      quark: (rows) => quark.tasks.bulkPut(rows),
    },
    { insert50: (fn, i) => fn(Array.from({ length: 50 }, (_, n) => row((i + 2) * 50 + n))) },
    pairs,
  )
  await collection.cleanup()
  quark.close()
  return { kvSamples, reactive, durable }
}
