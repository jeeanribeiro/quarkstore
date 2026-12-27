import { expect, test, vi } from 'vitest'
import * as kv from '../packages/idb-keyval/src/index.js'
import * as old from 'idb-keyval'
import { privateWindow } from './private-window.js'

// Compile-time check of all named exports, including the custom store callback.
const compatible: typeof old = kv
test('the main idb-keyval entry point has exactly the same named exports', () => {
  expect(Object.keys(compatible).sort()).toEqual(Object.keys(old).sort())
})

test('both libraries use the original default store and preserve native keys', async () => {
  await old.setMany([
    [4, 'number'],
    ['4', 'string'],
    [new Date(33), 'date'],
    [new Uint8Array([1, 2]), 'binary'],
    [['a', 3], { a: 1 }],
  ])
  const results = await kv.getMany([
    4,
    '4',
    new Date(33),
    new Uint8Array([1, 2]),
    ['a', 3],
    ['a', 3],
    'missing',
  ])
  expect(results).toEqual(['number', 'string', 'date', 'binary', { a: 1 }, { a: 1 }, undefined])
  expect(results[4]).not.toBe(results[5])
  expect(await kv.entries()).toEqual(await old.entries())
  expect(await kv.keys()).toEqual(await old.keys())
  expect(await kv.values()).toEqual(await old.values())
  await kv.delMany([4, new Date(33)])
  expect(await old.getMany([4, '4', new Date(33)])).toEqual([undefined, 'string', undefined])
  await kv.del('4')
  expect(await old.get('4')).toBeUndefined()
  await kv.clear()
  expect(await old.keys()).toEqual([])
})

test('custom providers work in either direction and atomic updates resolve void', async () => {
  const name = crypto.randomUUID()
  const a = kv.createStore(name, 'posts')
  const b = old.createStore(name, 'posts')
  await old.set('n', 1, a)
  const done = await Promise.all(
    Array.from({ length: 60 }, (_, i) => kv.update<number>('n', (n) => (n ?? 0) + 1, i % 2 ? a : b)),
  )
  expect(done.every((result) => result === undefined)).toBe(true)
  expect(await old.get('n', a)).toBe(61)
  expect(await kv.get('n', b)).toBe(61)
  expect(await kv.get('n')).toBeUndefined()
  await kv.setMany(
    [
      ['n', 2],
      ['n', 3],
    ],
    a,
  )
  expect(await old.get('n', b)).toBe(3)
  await kv.setMany([], a)
  await kv.delMany([], a)
  expect(await kv.getMany([], a)).toEqual([])
})

test('bad batches roll back earlier requests and update failures preserve the old value', async () => {
  const use = kv.createStore(crypto.randomUUID(), 'a')
  await kv.set('stable', 1, use)
  await expect(
    kv.setMany(
      [
        ['stable', 2],
        ['bad', () => 0],
      ],
      use,
    ),
  ).rejects.toMatchObject({ name: 'DataCloneError' })
  await expect(kv.delMany(['stable', NaN], use)).rejects.toMatchObject({ name: 'DataError' })
  const error = new Error('updater stopped')
  await expect(
    kv.update(
      'stable',
      () => {
        throw error
      },
      use,
    ),
  ).rejects.toBe(error)
  await expect(kv.update('stable', () => () => 0, use)).rejects.toMatchObject({
    name: 'DataCloneError',
  })
  expect(await kv.entries(use)).toEqual([['stable', 1]])
  await expect(kv.set(NaN, 3, use)).rejects.toMatchObject({ name: 'DataError' })
  await kv.set('stable', 4, use)
  expect(await kv.get('stable', use)).toBe(4)
})

test('request listeners coexist, transaction aborts reject and connections reopen on upgrade', async () => {
  const name = crypto.randomUUID(),
    use = kv.createStore(name, 'kv')
  await kv.set('x', 3, use)
  const listener = vi.fn()
  await use('readonly', async (store) => {
    const req = store.get('x')
    req.onsuccess = listener
    expect(await kv.promisifyRequest(req)).toBe(3)
  })
  expect(listener).toHaveBeenCalledOnce()
  await expect(
    use('readwrite', (store) => {
      const p = kv.promisifyRequest(store.transaction)
      store.transaction.abort()
      return p
    }),
  ).rejects.toMatchObject({ name: 'AbortError' })
  const upgraded = await kv.promisifyRequest(indexedDB.open(name, 2))
  upgraded.close()
  expect(await kv.get('x', use)).toBe(3)
  const stale = kv.createStore(name, 'missing')
  await expect(kv.get('x', stale)).rejects.toMatchObject({ name: 'NotFoundError' })
  await expect(kv.promisifyRequest(indexedDB.open(name, 1))).rejects.toMatchObject({
    name: 'VersionError',
  })
})

test('failed opens are retried and an aborted batch in a custom store rejects', async () => {
  const name = crypto.randomUUID(),
    use = kv.createStore(name, 'kv')
  const error = new DOMException('unavailable', 'SecurityError')
  const open = vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => {
    throw error
  })
  try {
    await expect(kv.get('x', use)).rejects.toBe(error)
  } finally {
    open.mockRestore()
  }
  await kv.set('x', 5, use)
  const abort: kv.UseStore = (mode, run) =>
    use(mode, (store) => {
      const p = run(store)
      store.transaction.abort()
      return p
    })
  await expect(kv.set('x', 6, abort)).rejects.toMatchObject({ name: 'AbortError' })
  expect(await kv.get('x', use)).toBe(5)
})

test('an updater cannot accidentally commit a custom transaction or hide a thrown value', async () => {
  const use = kv.createStore(crypto.randomUUID(), 'posts')
  await kv.set('n', 9, use)
  const custom: kv.UseStore = (mode, run) =>
    use(mode, (store) => {
      const result = run(store)
      if (mode === 'readwrite') store.put(23, 'also')
      return result
    })
  await kv.set('n', 11, custom)
  await kv.update<number>('n', (value) => (value ?? 0) + 1, custom)
  expect(await kv.getMany(['n', 'also'], use)).toEqual([12, 23])
  await expect(
    kv.update(
      'n',
      () => {
        throw null
      },
      use,
    ),
  ).rejects.toBeNull()
  expect(await kv.get('n', use)).toBe(12)
  const entries = await kv.entries(use)
  expect(entries).toEqual([
    ['also', 23],
    ['n', 12],
  ])
})

test('a failed read inside an update does not run the updater or trap later work', async () => {
  const use = kv.createStore(crypto.randomUUID(), 'posts')
  const run = vi.fn(() => 0)
  await expect(kv.update(NaN, run, use)).rejects.toMatchObject({ name: 'DataError' })
  expect(run).not.toHaveBeenCalled()
  await kv.set('ok', 'yes', use)
  expect(await old.get('ok', use)).toBe('yes')
})

test('an early commit is only for a single write, so a failure can undo a batch', async () => {
  const use = kv.createStore(crypto.randomUUID(), 'files')
  await use('readonly', () => undefined)
  const commit = vi.spyOn(IDBTransaction.prototype, 'commit')
  const commits = async (work: Promise<unknown>) => {
    commit.mockClear()
    expect(await work).toBeUndefined()
    return commit.mock.calls.length
  }
  try {
    expect(await commits(kv.set('a', 1, use))).toBe(1)
    expect(await commits(kv.update('a', () => 2, use))).toBe(1)
    expect(await commits(kv.del('a', use))).toBe(1)
    expect(await commits(kv.clear(use))).toBe(1)
    const pairs: [string, number][] = [
      ['a', 1],
      ['b', 2],
    ]
    expect(await commits(kv.setMany(pairs, use))).toBe(0)
    expect(await commits(kv.delMany(['a', 'b'], use))).toBe(0)
  } finally {
    commit.mockRestore()
  }
})

test('a value that the browser refuses after an early commit rejects with the reason', async () => {
  const name = crypto.randomUUID()
  const open = indexedDB.open(name)
  open.onupgradeneeded = () => {
    open.result.createObjectStore('plain')
    open.result.createObjectStore('indexed').createIndex('slug', 'slug', { unique: true })
  }
  ;(await kv.promisifyRequest(open)).close()
  const stores = ['plain', 'indexed'].map((store) => kv.createStore(name, store))
  for (const use of stores)
    await kv.setMany(
      [
        ['a', { slug: 'taken' }],
        ['b', 'old'],
      ],
      use,
    )
  const taken = { name: 'ConstraintError' }
  await expect(kv.set('b', { slug: 'taken' }, stores[1])).rejects.toMatchObject(taken)
  await expect(kv.update('b', () => ({ slug: 'taken' }), stores[1])).rejects.toMatchObject(taken)
  privateWindow()
  const file = new Blob(['hello']),
    refused = { name: 'UnknownError' }
  for (const use of stores)
    for (const value of [file, { file }, [file]]) {
      await expect(kv.set('b', value, use)).rejects.toMatchObject(refused)
      await expect(kv.update('b', () => value, use)).rejects.toMatchObject(refused)
      const batch: [string, unknown][] = [
        ['b', value],
        ['c', 'undone'],
      ]
      await expect(kv.setMany(batch, use)).rejects.toMatchObject(refused)
      expect(await kv.entries(use)).toEqual([
        ['a', { slug: 'taken' }],
        ['b', 'old'],
      ])
    }
})

test('direct createStore writes commit early while decorated providers keep ownership', async () => {
  const use = kv.createStore(crypto.randomUUID(), 'attachments')
  await use('readonly', () => undefined)
  const commit = vi.spyOn(IDBTransaction.prototype, 'commit')
  try {
    await kv.set(1, 'first', use)
    expect(commit).toHaveBeenCalledOnce()
    const wrapper: kv.UseStore = (mode, run) =>
      use(mode, (store) => {
        const result = run(store)
        store.put('extra', 3)
        return result
      })
    // Forwarding or decorating a store does not grant commit permission.
    Object.assign(wrapper, use)
    await kv.set(2, 'second', wrapper)
    expect(commit).toHaveBeenCalledOnce()
    expect(await kv.getMany([1, 2, 3], use)).toEqual(['first', 'second', 'extra'])
  } finally {
    commit.mockRestore()
  }
})
