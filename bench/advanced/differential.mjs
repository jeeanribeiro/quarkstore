// Additional seeded differential tests. Browser timing never uses fake IndexedDB.
import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { sha, pathFor } from './tools.mjs'
import * as previewIdb from '@quarkstore/idb'
import Preview from '@quarkstore/dexie'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'

// The fixture also installs legacy versions for application comparisons.
const stockIdb = await import(pathToFileURL(pathFor('idb', true)))
const { default: Stock } = await import(pathToFileURL(pathFor('dexie', true)))
const report = {
  seed: 604193,
  idb: 0,
  dexie: 0,
  updates: 0,
  inputs: Object.fromEntries(['idb', 'dexie'].map((k) => [k, sha(readFileSync(pathFor(k, false)))])),
}
let state = report.seed
function choose(n) {
  state = (Math.imul(1664525, state) + 1013904223) >>> 0
  return Math.floor((state * n) / 4294967296)
}
const equal = (kind, a, b) => {
  assert.deepStrictEqual(b, a, kind + ' comparison ' + report[kind])
  report[kind]++
}
const keys = Array.from({ length: 80 }, (_, i) => (i % 2 ? i : String(i).padStart(4, '0')))
const rows = keys.map((id, i) => ({ id, group: i % 7, record: { tick: i } }))
const a = await stockIdb.openDB('native', 1, {
  upgrade(db) {
    db.createObjectStore('items', { keyPath: 'id' }).createIndex('groups', 'group')
  },
})
const b = await previewIdb.openDB('native')
for (const [i, row] of rows.entries()) await (i % 2 ? a : b).put('items', row)
for (let i = 0; i < 500; i++) {
  const other = i % 2 ? a : b
  const key = keys[choose(keys.length)]
  const q = choose(9)
  switch (i % 5) {
    case 0:
      await other.put('items', { id: key, group: q, record: { tick: i } })
      break
    case 1:
      await other.delete('items', key)
      break
    case 2:
      equal(
        'idb',
        await a.getAllKeysFromIndex('items', 'groups', q),
        await b.getAllKeysFromIndex('items', 'groups', q),
      )
      break
    case 3:
      equal(
        'idb',
        await a.countFromIndex('items', 'groups', q),
        await b.countFromIndex('items', 'groups', q),
      )
      break
    case 4:
      equal(
        'idb',
        await a.getAllFromIndex('items', 'groups', q),
        await b.getAllFromIndex('items', 'groups', q),
      )
      break
  }
  equal('idb', await a.get('items', key), await b.get('items', key))
}
a.close()
b.close()
await previewIdb.deleteDB('native')

assert.notEqual(Stock, Preview)
const instances = [Stock, Preview].map((D) => {
  const db = new D('dexie-shared')
  db.version(1).stores({ items: 'id,group' })
  return db
})
const tables = instances.map((db) => db.table('items'))
await tables[0].bulkPut(rows)
for (let i = 0; i < 500; i++) {
  const request = Array.from({ length: 1 + choose(55) }, () => keys[choose(keys.length)])
  if (i % 3 === 0) request.push('absent')
  if (i % 7 === 0) request.push(...keys)
  if (i % 13 === 0) await tables[i % 2].delete(keys[choose(keys.length)])
  if (i % 17 === 0) await tables[i % 2].put(rows[choose(rows.length)])
  const select = (t) => t.where('id').anyOf(request)
  const list = await Promise.all(tables.map((t) => select(t).toArray()))
  equal('dexie', ...list)
  const transformed = (t) => {
    const c = select(t)
    switch (i % 5) {
      case 0:
        return c.reverse().toArray()
      case 1:
        return c.offset(2).limit(7).toArray()
      case 2:
        return c.and((item) => item.group < 4).toArray()
      case 3:
        return c.primaryKeys()
      case 4:
        return c.sortBy('group')
    }
  }
  equal('dexie', ...(await Promise.all(tables.map(transformed))))
}
instances[0].close()
await instances[1].delete()
// Apply the same writes to independent stores. Compare both the public result
// and all committed values, including the rows a failed update must leave alone.
const copies = [Stock, Preview].map((D, i) => {
  const db = new D('updates-' + i)
  db.version(1).stores({ rows: 'id,&unique,group' })
  return db
})
const updateTables = copies.map((db) => db.table('rows'))
await Promise.all(updateTables.map((t) => t.bulkAdd(rows.map((v, i) => ({ ...v, unique: i })))))
for (let i = 0; i < 500; i++) {
  const pos = choose(keys.length)
  const id = i % 13 === 0 ? 'missing' : keys[pos]
  const group = choose(7)
  async function modify(t) {
    try {
      switch (i % 6) {
        case 0:
          return await t.update(id, { 'record.tick': i, group })
        case 1:
          return await t.update({ id }, { unique: (pos + 1) % keys.length })
        case 2:
          return await t.where('id').equals(id).modify({ group })
        case 3:
          return await t.update(id, { 'record.extra': i % 2 ? undefined : group })
        case 4:
          return await t
            .where('id')
            .equals(id)
            .filter((r) => r.group === group)
            .modify({ 'record.tick': -i })
        case 5:
          return await t.update(id, { group, 'record.extra': undefined })
      }
    } catch (e) {
      if (!e.failures || e.failures[0].name !== 'ConstraintError') throw e
      return [e.name, e.successCount, e.failures.map((err) => err.name)]
    }
  }
  equal('updates', ...(await Promise.all(updateTables.map(modify))))
  equal('updates', ...(await Promise.all(updateTables.map((t) => t.toArray()))))
}
await Promise.all(copies.map((db) => db.delete()))
console.log(report)
mkdirSync('artifacts', { recursive: true })
writeFileSync('artifacts/database-differential.json', JSON.stringify(report, null, 2) + '\n')
