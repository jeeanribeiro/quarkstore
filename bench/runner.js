import { createStore } from 'quarkstore-idb'
import { createInstance } from 'quarkstore-idb/compat'
import lf from 'localforage'
import 'localforage-setitems'
import 'localforage-getitems'
import * as kv from 'idb-keyval'
import Dexie from 'dexie'

function request(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
}
export const names = [
  'localForage',
  'localForage + plugins',
  'idb-keyval',
  'Dexie',
  'IndexedDB',
  'QuarkStore',
  'QuarkStore auto',
  'QuarkStore many',
  'QuarkStore compat auto',
]
const now = () => performance.now()
async function open() {
  const name = 'qs-bench-' + crypto.randomUUID(),
    storeName = 'records',
    o = { name, storeName }
  const lfdb = lf.createInstance({ ...o, driver: lf.INDEXEDDB })
  const start = now()
  const qs = createStore(o)
  await qs.get('startup')
  const cold = now() - start
  const t = now()
  await qs.get('startup')
  const warm = now() - t
  // Use a separate localForage database for its internal feature-detection store.
  const legacyName = name + '-lf'
  lfdb.config({ name: legacyName })
  await lfdb.ready()
  const auto = createStore({ ...o, batching: 'atomic' })
  const compat = createInstance({ ...o, batching: 'atomic' })
  const db = await request(indexedDB.open(name))
  const dex = new Dexie(name + '-dex')
  dex.version(1).stores({ records: '' })
  await dex.open()
  const idb = kv.createStore(name, storeName)
  let connection
  await idb('readonly', (s) => {
    connection = s.transaction.db
  })
  await auto.count()
  await compat.ready()
  const native = (rw, fn) =>
    new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, rw ? 'readwrite' : 'readonly')
      const read = fn(tx.objectStore(storeName))
      tx.oncomplete = () => resolve(read?.map((r) => r.result))
      tx.onabort = () => reject(tx.error)
    })
  async function close() {
    qs.close()
    auto.close()
    compat.close()
    db.close()
    connection.close()
    await dex.delete()
    await lfdb.dropInstance({ name: legacyName })
    await request(indexedDB.deleteDatabase(name))
  }
  return { qs, auto, compat, lfdb, idb, dex, native, close, cold, warm }
}
function payload(kind, i, seed) {
  const tag = seed + '-' + i
  if (kind === 'binary') return new Uint8Array(65536).fill((i + seed) % 256)
  if (kind === 'json') return { tag, data: 'y'.repeat(65536) }
  return tag.padEnd(512, 'x')
}
function equal(a, b, kind) {
  if (kind === 'binary')
    return a instanceof Uint8Array && a.length === b.length && a.every((v, i) => v === b[i])
  if (kind === 'json') return a?.tag === b.tag && a.data === b.data
  return a === b
}
const sequential = async (list, fn) => {
  const values = []
  for (const v of list) values.push(await fn(v))
  return values
}
export async function run(
  {
    count = 1000,
    rounds = 5,
    warmup = 1,
    kind = 'text',
    serial = false,
    chunk = count,
    select = names,
  } = {},
  progress = () => {},
) {
  const { qs, auto, compat, lfdb, idb, dex, native, close, cold, warm } = await open()
  const allKeys = Array.from({ length: count }, (_, i) => 'item-' + String(i).padStart(6, '0'))
  const samples = Object.fromEntries(select.map((n) => [n, { write: [], read: [], heapDelta: [] }]))
  const each = serial ? sequential : (list, fn) => Promise.all(list.map(fn))
  try {
    for (let r = 0; r < rounds + warmup; r++) {
      for (let j = 0; j < select.length; j++) {
        const name = select[(j + r) % select.length],
          index = names.indexOf(name)
        const operations = []
        for (let start = 0; start < count; start += chunk) {
          const keys = allKeys.slice(start, start + chunk)
          const values = keys.map((k, i) => payload(kind, i, r * 10 + index))
          const entries = keys.map((k, i) => [k, values[i]])
          const items = entries.map(([key, value]) => ({ key, value }))
          const singles = (store) => [
            () => each(entries, ([k, v]) => store.set(k, v)),
            () => each(keys, (k) => store.get(k)),
          ]
          const legacy = (store) => [
            () => each(entries, ([k, v]) => store.setItem(k, v)),
            () => each(keys, (k) => store.getItem(k)),
          ]
          const [write, read] = [
            legacy(lfdb),
            [() => lfdb.setItems(items), () => lfdb.getItems(keys)],
            [() => kv.setMany(entries, idb), () => kv.getMany(keys, idb)],
            [() => dex.records.bulkPut(values, keys), () => dex.records.bulkGet(keys)],
            [
              () =>
                native(true, (s) => {
                  for (const [k, v] of entries) s.put(v, k)
                }),
              () => native(false, (s) => keys.map((k) => s.get(k))),
            ],
            singles(qs),
            singles(auto),
            [() => qs.setMany(entries), () => qs.getMany(keys)],
            legacy(compat),
          ][index]
          operations.push({ write, read, keys, values })
        }
        if (index < 2) await lfdb.clear()
        else if (index === 3) await dex.records.clear()
        else await qs.clear()
        const heap = performance.memory?.usedJSHeapSize
        const t0 = now()
        for (const operation of operations) await operation.write()
        const t1 = now()
        for (const operation of operations) operation.data = await operation.read()
        const t2 = now()
        const delta = heap === undefined ? null : performance.memory.usedJSHeapSize - heap
        for (const { keys, values, data } of operations)
          if (!values.every((v, i) => equal(data[index === 1 ? keys[i] : i], v, kind)))
            throw Error(name + ' data mismatch')
        if (r >= warmup) {
          const row = samples[name]
          row.write.push(t1 - t0)
          row.read.push(t2 - t1)
          row.heapDelta.push(delta)
        }
        progress({ name, current: r * select.length + j + 1, total: (rounds + warmup) * select.length })
      }
    }
    return { kind, count, rounds, warmup, serial, chunk, cold, warm, samples }
  } finally {
    await close()
  }
}
