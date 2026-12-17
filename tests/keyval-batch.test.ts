import { expect, test, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { createStore, del, get, set, setMany, type UseStore } from '../packages/idb-keyval/src/index.js'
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

test('dense integer reads check exact keys before copying values in one transaction', async () => {
  const use = store()
  const keys = Array.from({ length: 32 }, (_, i) => i - 16)
  const rows = keys.map((id) => ({ id }))
  await setMany(
    keys.map((key, i) => [key, rows[i]] as const),
    use,
  )
  const read = vi.spyOn(IDBObjectStore.prototype, 'getAll')
  const probe = vi.spyOn(IDBObjectStore.prototype, 'getAllKeys')
  const tx = vi.spyOn(IDBDatabase.prototype, 'transaction')
  try {
    const request = [...keys]
    const result = getManyDense(request, use)
    request.reverse()
    expect(await result).toEqual(rows)
    expect(probe).toHaveBeenCalledWith(expect.any(IDBKeyRange), keys.length + 1)
    expect(read).toHaveBeenCalledWith(expect.any(IDBKeyRange), keys.length)
    expect(tx).toHaveBeenCalledOnce()
    read.mockClear()
    await set(0.5, new Uint8Array(1 << 20), use)
    tx.mockClear()
    expect(await getManyDense(keys, use)).toEqual(rows)
    expect(tx).toHaveBeenCalledOnce()
    await del(0, use)
    // Same range cardinality, but a fractional record has taken the missing key's place.
    expect(await getManyDense(keys, use)).toEqual(rows.map((row) => (row.id === 0 ? undefined : row)))
    expect(probe).toHaveBeenCalledTimes(3)
    expect(read).not.toHaveBeenCalled()
  } finally {
    tx.mockRestore()
    read.mockRestore()
    probe.mockRestore()
  }
})

test('dense reads preserve leading, interior and trailing gaps without point reads', async () => {
  const use = store()
  const keys = Array.from({ length: 32 }, (_, i) => i - 16)
  await setMany(
    [
      [-15, 'start'],
      [0, 'middle'],
      [2, undefined],
      [14, 'end'],
    ],
    use,
  )
  const get = vi.spyOn(IDBObjectStore.prototype, 'get')
  try {
    const values = await getManyDense(keys, use)
    expect(values).toStrictEqual(
      keys.map((k) => (k === -15 ? 'start' : k === 0 ? 'middle' : k === 14 ? 'end' : undefined)),
    )
    expect(
      await getManyDense(
        keys.map((k) => k + 128),
        use,
      ),
    ).toStrictEqual(keys.map(() => undefined))
    expect(get).not.toHaveBeenCalled()
  } finally {
    get.mockRestore()
  }
})

test('nonconsecutive keys, holes, providers and unsafe integers keep point-read semantics', async () => {
  const use = store()
  const ids = Array.from({ length: 16 }, (_, i) => i)
  await setMany(
    ids.map((id) => [id, { id }] as const),
    use,
  )
  const probe = vi.spyOn(IDBObjectStore.prototype, 'getAllKeys')
  try {
    const wrapped: UseStore = (mode, run) => use(mode, run)
    expect(await getManyDense(ids, wrapped)).toEqual(ids.map((id) => ({ id })))
    expect(await getManyDense(ids.slice(1), use)).toHaveLength(15)
    expect(await getManyDense([...ids].reverse(), use)).toEqual(
      [...ids].reverse().map((id) => ({ id })),
    )
    const repeated = await getManyDense([...ids, 0], use)
    expect(repeated[0]).toEqual(repeated[16])
    expect(repeated[0]).not.toBe(repeated[16])
    const holes = ids.slice()
    delete holes[8]
    expect(await getManyDense(holes, use)).toStrictEqual(
      ids.map((id) => (id === 8 ? undefined : { id })),
    )
    await expect(getManyDense([...ids, NaN], use)).rejects.toMatchObject({ name: 'DataError' })
    const high = ids.map((id) => Number.MAX_SAFE_INTEGER - 14 + id)
    expect(await getManyDense(high, use)).toEqual(ids.map(() => undefined))
    expect(probe).not.toHaveBeenCalled()
    expect(
      await getManyDense(
        high.map((key) => key - 1),
        use,
      ),
    ).toEqual(ids.map(() => undefined))
    expect(probe).toHaveBeenCalledOnce()
  } finally {
    probe.mockRestore()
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

test('batch recovery does not replay a quota failure or an unknown commit outcome', async () => {
  const use = store()
  await set('stable', 'old', use)
  const issue = vi.spyOn(IDBObjectStore.prototype, 'put')
  try {
    issue.mockImplementationOnce(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    await expect(
      setManySettled(
        [
          ['stable', 'new'],
          ['two', 2],
        ],
        use,
      ),
    ).rejects.toMatchObject({ name: 'QuotaExceededError' })
    expect(issue).toHaveBeenCalledTimes(1)
    expect(await get('stable', use)).toBe('old')
    issue.mockClear()
    const commit = vi.spyOn(IDBTransaction.prototype, 'commit')
    const failure = new Error('commit interrupted')
    try {
      commit.mockImplementationOnce(function (this: IDBTransaction) {
        this.abort()
        throw failure
      })
      await expect(
        setManySettled(
          [
            ['stable', 1],
            ['two', 2],
          ],
          use,
        ),
      ).rejects.toBe(failure)
      expect(issue).toHaveBeenCalledTimes(2)
      expect(await get('stable', use)).toBe('old')
    } finally {
      commit.mockRestore()
    }
  } finally {
    issue.mockRestore()
  }
})

test('a wrapped provider may reject synchronously without suppressing other records', async () => {
  const use = store()
  let calls = 0
  const custom: UseStore = (mode, run) => {
    if (++calls === 2) throw new Error('rejected by provider')
    return use(mode, run)
  }
  const result = await setManySettled(
    [
      ['first', 1],
      ['second', 2],
      ['last', 3],
    ],
    custom,
  )
  expect(result.map((x) => x.status)).toEqual(['fulfilled', 'rejected', 'fulfilled'])
  expect(await getManyDense(['first', 'second', 'last'], use)).toEqual([1, undefined, 3])
})
