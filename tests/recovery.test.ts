import { test, expect, vi } from 'vitest'
import { createInstance } from '../packages/quarkstore/src/compat.js'
import { createStore } from '../packages/quarkstore/src/index.js'
import { createCache } from '../packages/quarkstore/src/cache.js'
test('blob probe, fallback encoding and submission order', async () => {
  const blob = new Blob(['sample'], { type: 'text/plain' })
  for (const support of ['native', 'missing', 'unsupported']) {
    const name = crypto.randomUUID(),
      db = createInstance({ name })
    const core = createStore({ name, storeName: 'keyvaluepairs' })
    if (support === 'missing') await core.count()
    await db.ready()
    const orig = IDBObjectStore.prototype.put
    const mock = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore,
      v,
      key,
    ) {
      if (support === 'unsupported' && v instanceof Blob)
        throw new DOMException('Blob', 'DataCloneError')
      return orig.call(this, v, key)
    })
    try {
      const [saved, read] = await Promise.all([db.setItem('a', blob), db.getItem<Blob>('a')])
      expect(await saved.text()).toBe('sample')
      expect(await read?.text()).toBe('sample')
      expect((await core.get('a')) instanceof Blob).toBe(support === 'native')
      if (support === 'missing') {
        const invalid = new Blob()
        vi.spyOn(invalid, 'arrayBuffer').mockRejectedValue(Error('encode'))
        const bad = db.setItem('x', invalid),
          good = db.setItem('b', 1)
        await expect(bad).rejects.toThrow('encode')
        await expect(good).resolves.toBe(1)
      }
    } finally {
      mock.mockRestore()
      db.close()
      core.close()
    }
  }
})
test('simulated quota failure preserves previous cache record', async () => {
  const cache = createCache({ name: crypto.randomUUID() })
  await cache.set('old', 'data')
  const mock = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => {
    throw new DOMException('Quota', 'QuotaExceededError')
  })
  try {
    await expect(cache.set('old', 42)).rejects.toMatchObject({ name: 'QuotaExceededError' })
  } finally {
    mock.mockRestore()
  }
  expect(await cache.get('old')).toBe('data')
  cache.close()
})
