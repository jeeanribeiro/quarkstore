import { expect, test, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { createStore, get, set, setMany, type UseStore } from '../packages/idb-keyval/src/index.js'
import { getManyDense, setManySettled } from '../packages/idb-keyval/src/batch.js'
import { createCache } from '../packages/quarkstore/src/cache.js'
import { drop } from '../packages/quarkstore/src/engine.js'
const store = () => createStore(crypto.randomUUID(), 'files')
const ids = Array.from({ length: 48 }, (_, i) => 'file-' + String(i).padStart(2, '0'))

test('batch waits for abort before retrying and preserves the failed file', async () => {
  const use = store()
  await set(ids[23], 'old', use)
  const calls = vi.spyOn(IDBDatabase.prototype, 'transaction')
  try {
    const items = ids.map((id, i) => [id, i] as const)
    expect((await setManySettled(items, use)).every((x) => x.status === 'fulfilled')).toBe(true)
    expect(calls).toHaveBeenCalledTimes(1)
    calls.mockClear()
    const result = await setManySettled(
      ids.map((id, i) => [id, i === 23 ? () => 0 : 'new']),
      use,
    )
    expect(calls).toHaveBeenCalledTimes(49)
    expect(result[23]).toMatchObject({ status: 'rejected', reason: { name: 'DataCloneError' } })
    expect(result.filter((x) => x.status === 'fulfilled')).toHaveLength(47)
    expect(await getManyDense(ids, use)).toEqual(ids.map((_, i) => (i === 23 ? 23 : 'new')))
  } finally {
    calls.mockRestore()
  }
})

test('an asynchronous constraint failure never replays a failed batch', async () => {
  const name = crypto.randomUUID()
  const req = indexedDB.open(name)
  req.onupgradeneeded = () =>
    req.result.createObjectStore('files').createIndex('code', 'code', { unique: true })
  await new Promise<void>((resolve, reject) => {
    req.onsuccess = () => {
      req.result.close()
      resolve()
    }
    req.onerror = () => reject(req.error)
  })
  const use = createStore(name, 'files')
  await expect(
    setManySettled(
      [
        ['a', { code: 1 }],
        ['b', { code: 1 }],
      ],
      use,
    ),
  ).rejects.toMatchObject({ name: 'ConstraintError' })
  expect(await get('a', use)).toBeUndefined()
})

test('an invalid key, duplicate ID or custom provider uses independent writes', async () => {
  const use = store()
  let calls = 0
  const provider: UseStore = (mode, run) =>
    use(mode, (s) => {
      calls++
      const result = run(s)
      s.put(true, 'extra')
      return result
    })
  expect(await setManySettled([], use)).toEqual([])
  expect(
    (
      await setManySettled(
        [
          ['a', 1],
          ['b', 2],
        ],
        provider,
      )
    ).map((x) => x.status),
  ).toEqual(['fulfilled', 'fulfilled'])
  expect(calls).toBe(2)
  expect(await get('extra', use)).toBe(true)
  expect(
    (
      await setManySettled(
        [
          [NaN, 1],
          ['x', 2],
        ],
        use,
      )
    )[0],
  ).toMatchObject({ status: 'rejected' })
  await setManySettled(
    [
      ['x', 3],
      ['x', 4],
    ],
    use,
  )
  expect(await get('x', use)).toBe(4)
  expect(
    await setManySettled([
      ['x', 1],
      ['y', 2],
    ]),
  ).toHaveLength(2)
  expect(await getManyDense(['y', 'x'])).toEqual([2, 1])
})

test('dense reads restore order and avoid copying unrelated values', async () => {
  const use = store()
  await setMany(
    ids.map((id) => [id, { id }]),
    use,
  )
  const read = vi.spyOn(IDBObjectStore.prototype, 'getAll')
  try {
    const rev = [...ids].reverse()
    expect(await getManyDense(rev, use)).toEqual(rev.map((id) => ({ id })))
    expect(read).toHaveBeenCalledOnce()
    read.mockClear()
    await set('file-15-gap', new Uint8Array(1 << 20), use)
    expect(await getManyDense(ids, use)).toEqual(ids.map((id) => ({ id })))
    const dup = await getManyDense([...ids, ids[0], new Date(2)], use)
    expect(dup[0]).not.toBe(dup[48])
    expect(dup[49]).toBeUndefined()
    expect((await getManyDense([...ids.slice(0, 16), 'file-15x'], use))[16]).toBeUndefined()
    expect(read).not.toHaveBeenCalled()
  } finally {
    read.mockRestore()
  }
})

test('factory-scoped caches isolate identical names, TTL and eviction', async () => {
  const factory = new IDBFactory()
  const name = crypto.randomUUID()
  const a = createCache({ factory, name, maxEntries: 1 })
  const b = createCache({ factory, name })
  const c = createCache({ factory: new IDBFactory(), name })
  try {
    await Promise.all([a.set('key', 'first'), c.set('key', 'other')])
    expect(await b.get('key')).toBe('first')
    await a.set('expired', 1, { ttl: 0 })
    expect(await b.get('expired')).toBeUndefined()
    await a.set('new', 2)
    expect(await b.get('key')).toBeUndefined()
    expect(await c.get('key')).toBe('other')
    await drop('unused', undefined, undefined, factory)
  } finally {
    a.close()
    b.close()
    c.close()
  }
})
