import 'fake-indexeddb/auto'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { createStore } from 'quarkstore-idb'

const quick = process.argv.includes('--quick')
const seeds = [0x963a672b, 0x107c3f52, 0x1db924aa, 0x8187cb5a]
const perSeed = quick ? 10000 : 500000
async function run(seed) {
  let state = seed
  const random = (n) => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) % n
  }
  const name = 'stress-' + seed
  const handles = ['atomic', 'atomic', 'independent'].map((batching) => createStore({ name, batching }))
  const model = new Map()
  const keys = [
    '',
    '__proto__',
    '\u0000',
    '📦',
    'e\u0301',
    'é',
    '\uffff',
    ...Array.from({ length: 240 }, (_, i) => 'doc-' + String(i).padStart(4, '0') + '.bin'),
  ]
  const counts = { get: 0, has: 0, set: 0, delete: 0, update: 0, clear: 0, rollback: 0 }
  let checks = 0,
    processed = 0,
    bursts = 0
  const snapshot = async (db) => {
    const rows = await db.entries()
    assert.equal(rows.length, model.size)
    assert.deepStrictEqual(new Map(rows), model)
    checks++
  }
  try {
    while (processed < perSeed) {
      const db = handles[random(handles.length)]
      const op = random(100),
        writes = op < 53
      const length = Math.min(1 + random(db === handles[2] ? 12 : 320), perSeed - processed)
      const pending = [],
        expectations = []
      const keyCount = random(2) ? keys.length : 12
      const rollback = writes && db !== handles[2] && random(24) === 0
      const bad = rollback ? random(length) : -1
      const base = random(keys.length)
      const stride = random(3)
      const single = op >= 95
      for (let j = 0; j < (single ? 1 : length); j++) {
        const key = keys[!writes && stride ? (base + j * stride) % keys.length : random(keyCount)]
        const x = random(0x7fffffff)
        const data = [
          null,
          undefined,
          false,
          '#' + x,
          { x, items: [true, seed] },
          x,
          new Uint8Array([j & 255, x & 255]),
          new Date(x),
        ]
        const value = random(3) ? x : data[random(data.length)]
        let expected
        if (single) {
          if (!random(12)) {
            counts.clear++
            pending.push(db.clear())
            model.clear()
          } else {
            counts.update++
            const previous = model.get(key)
            expected = (typeof previous === 'number' ? previous : 0) + 1
            pending.push(db.update(key, (v) => (typeof v === 'number' ? v : 0) + 1))
            model.set(key, expected)
          }
        } else if (writes) {
          if (j !== bad && !random(7)) {
            counts.delete++
            pending.push(db.delete(key))
            if (!rollback) model.delete(key)
          } else {
            counts.set++
            pending.push(db.set(key, j === bad ? () => {} : value))
            if (!rollback) model.set(key, value)
          }
        } else if (op >= 89) {
          counts.has++
          expected = model.has(key)
          pending.push(db.has(key))
        } else {
          counts.get++
          expected = model.get(key)
          pending.push(db.get(key))
        }
        expectations.push(expected)
      }
      if (rollback) {
        const result = await Promise.allSettled(pending)
        assert(result.every((p) => p.status === 'rejected' && p.reason.name === 'DataCloneError'))
        counts.rollback++
        await snapshot(handles[2])
      } else assert.deepStrictEqual(await Promise.all(pending), expectations)
      processed += pending.length
      if (++bursts % 100 === 0) await snapshot(handles[random(3)])
    }
    await snapshot(handles[2])
    assert.equal(
      counts.set + counts.delete + counts.has + counts.get + counts.update + counts.clear,
      processed,
    )
    return { seed, processed, bursts, checks, counts }
  } catch (e) {
    console.error({ seed, processed, bursts })
    throw e
  } finally {
    handles.forEach((db) => db.close())
    await new Promise((resolve, reject) => {
      const req = indexedDB.deleteDatabase(name)
      req.onsuccess = resolve
      req.onerror = () => reject(req.error)
    })
  }
}
const records = []
for (const seed of seeds) {
  const record = await run(seed)
  console.log(JSON.stringify(record))
  records.push(record)
}
const dist = quick ? 'lab/dist' : 'lab/results'
mkdirSync(dist, { recursive: true })
const hash = createHash('sha256')
for (const file of ['engine', 'store', 'index'])
  hash.update(readFileSync('packages/quarkstore/dist/' + file + '.js'))
const data = {
  version: JSON.parse(readFileSync('packages/quarkstore/package.json')).version,
  backend: 'fake-indexeddb',
  node: process.version,
  hash: hash.digest('hex'),
  date: new Date().toISOString(),
  records,
  total: records.reduce((sum, r) => sum + r.processed, 0),
}
writeFileSync(dist + '/random.json', JSON.stringify(data, null, 2) + '\n')
console.log(data.total, 'randomized API calls checked')
