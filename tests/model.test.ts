import { expect, test } from 'vitest'
import { createStore } from '../packages/quarkstore/src/index.js'
import { createCache } from '../packages/quarkstore/src/cache.js'

// Exercise barriers and request ordering in a single synchronous burst.
// The reference map is intentionally independent from IndexedDB.
for (const batching of ['atomic', 'independent'] as const) {
  test('seeded ordering model, ' + batching, async () => {
    let state = 1531
    function next(n: number) {
      state = (state * 16807) % 2147483647
      return state % n
    }
    const name = crypto.randomUUID()
    const first = createStore<Record<string, number>>({ name, batching })
    const second = createStore<Record<string, number>>({ name, batching })
    const model = new Map<string, number>()
    const checks: Promise<unknown>[] = []
    for (let i = 0; i < 200; i++) {
      const db = next(2) ? first : second
      const key = 'k' + next(10)
      switch (next(7)) {
        case 0: {
          const v = model.get(key)
          checks.push(db.get(key).then((actual) => expect(actual).toBe(v)))
          break
        }
        case 1: {
          const value = (model.get(key) ?? 0) + 1
          model.set(key, value)
          checks.push(db.update(key, (v) => (v ?? 0) + 1).then((actual) => expect(actual).toBe(value)))
          break
        }
        case 2: {
          model.delete(key)
          checks.push(db.delete(key))
          break
        }
        case 3: {
          const copy = [...model.entries()].sort(([a], [b]) => a.localeCompare(b))
          checks.push(db.entries().then((list) => expect(list).toEqual(copy)))
          break
        }
        case 4: {
          model.set(key, i + 1)
          checks.push(
            db.setMany([
              [key, i],
              [key, i + 1],
            ]),
          )
          break
        }
        default: {
          model.set(key, i)
          checks.push(db.set(key, i))
        }
      }
    }
    await Promise.all(checks)
    expect(new Map(await first.entries())).toEqual(model)
    first.close()
    second.close()
  })
}
test('byte eviction can remove multiple older entries without touching durable data', async () => {
  const name = crypto.randomUUID()
  const db = createStore({ name })
  const cache = createCache<string>({ name, maxBytes: 6, sizeOf: (s) => s.length })
  await db.set('a', 100)
  await cache.set('a', 'aa')
  await cache.set('b', 'bb')
  await cache.set('c', 'cc')
  await cache.set('d', 'dddddd')
  expect(await cache.get('a')).toBeUndefined()
  expect(await cache.stats()).toEqual({ count: 1, bytes: 6 })
  expect(await db.get('a')).toBe(100)
  cache.close()
  db.close()
})
