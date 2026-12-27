import { expect, test, vi } from 'vitest'
import { createStore } from '../packages/quarkstore/src/index.js'
import { createInstance, INDEXEDDB } from '../packages/quarkstore/src/compat.js'
import { engine, drop } from '../packages/quarkstore/src/engine.js'
import { createCache } from '../packages/quarkstore/src/cache.js'
import { privateWindow } from './private-window.js'
const name = () => crypto.randomUUID()
test('schema, tuple inference and keyset pagination', async () => {
  const db = createStore<{ a: string; b: number; c: boolean }>()
  if (false) {
    // @ts-expect-error schema type mismatch
    db.set('a', 12)
    // @ts-expect-error invalid tuple
    db.setMany([['a', 123]])
    // @ts-expect-error key
    db.get('d')
  }
  await db.setMany([
    ['b', 2],
    ['a', 'abc'],
    ['c', false],
  ])
  const [b, a] = await db.getMany(['b', 'a'])
  expect(b?.toFixed()).toBe('2')
  expect(a?.toUpperCase()).toBe('ABC')
  expect(await db.entries({ after: 'a', limit: 1 })).toEqual([['b', 2]])
  expect(await db.entries()).toEqual([
    ['a', 'abc'],
    ['b', 2],
    ['c', false],
  ])
  await expect(db.entries({ limit: 0 })).rejects.toThrow('limit')
  await db.deleteMany(['a', 'b'])
  expect(await db.keys()).toEqual(['c'])
  await db.clear()
  expect(await db.count()).toBe(0)
  db.close()
  db.close()
  await expect(db.get('b')).rejects.toThrow('closed')
})
test('commit barriers and rollback boundaries', async () => {
  for (const batching of ['independent', 'atomic'] as const) {
    const db = createStore({ name: name(), batching })
    const [a, b] = await Promise.allSettled([db.set('a', true), db.set('b', () => {})])
    expect(a.status).toBe(batching === 'atomic' ? 'rejected' : 'fulfilled')
    expect(b.status).toBe('rejected')
    expect(await db.has('a')).toBe(batching !== 'atomic')
    await expect(
      db.setMany([
        ['x', 1],
        ['z', () => {}],
      ]),
    ).rejects.toMatchObject({ name: 'DataCloneError' })
    expect(await db.get('x')).toBeUndefined()
    expect(
      await Promise.all([db.set('x', 3), db.get('x'), db.has('x'), db.delete('x'), db.get('x')]),
    ).toEqual([undefined, 3, true, undefined, undefined])
    await expect(db.get(1 as never)).rejects.toThrow('string')
    await db.set('u', undefined)
    expect(await db.has('u')).toBe(true)
    const pending = db.set('a', 'survives')
    db.close()
    await pending
  }
})
test('atomic concurrent increments across connections, aborting updater, no stale state', async () => {
  const o = { name: name(), batching: 'atomic' } as const
  const a = createStore(o),
    b = createStore(o)
  const all = Array.from({ length: 30 }, (_, i) =>
    (i % 2 ? a : b).update('n', (x) => Number(x ?? 0) + 1),
  )
  expect(await Promise.all(all)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1))
  await expect(a.update('n', async () => 1)).rejects.toThrow('synchronous')
  await expect(
    a.update('n', () => {
      throw Error('stop')
    }),
  ).rejects.toThrow('stop')
  expect(await b.get('n')).toBe(30)
  await Promise.all([a.set('n', 1), b.set('n', 2), a.set('n', 3)])
  expect(await a.get('n')).toBe(3)
  a.close()
  b.close()
})
test('migration configuration and driver gate', async () => {
  const db = createInstance()
  expect(db.config('name')).toBe('localforage')
  expect(db.config({ name: name(), storeName: 'one two' })).toBe(true)
  expect(db.config().storeName).toBe('one_two')
  expect(db.driver()).toBe(INDEXEDDB)
  expect(db.supports(INDEXEDDB)).toBe(true)
  expect(db.supports('webSQLStorage')).toBe(false)
  expect(() => db.config({ version: 0 })).toThrow()
  expect(() => createInstance({ driver: [INDEXEDDB, db.WEBSQL] })).toThrow()
  const fail = vi.fn(),
    ok = vi.fn()
  await expect(db.setDriver(db.LOCALSTORAGE, ok, fail)).rejects.toThrow('IndexedDB')
  expect(fail).toHaveBeenCalledOnce()
  await db.setDriver([INDEXEDDB], ok)
  expect(ok).toHaveBeenCalledOnce()
  await db.setDriver(INDEXEDDB)
  await db.ready()
  expect(db.config({ name: 'no' })).toBeInstanceOf(Error)
  db.close()
})
test('legacy null, blob, callbacks, stop on non-undefined, errors', async () => {
  const db = createInstance({ name: name() })
  const cb = vi.fn()
  await db.setItem('a', null, cb)
  await db.setItem('b', undefined)
  expect(cb).toHaveBeenCalledWith(null, null)
  expect(await db.getItem('a')).toBeNull()
  expect(await db.getItem('missing')).toBeNull()
  await db.setItem('c', { __local_forage_encoded_blob: true, data: btoa('legacy'), type: 'text/plain' })
  const blob = await db.getItem<Blob>('c')
  expect(await blob?.text()).toBe('legacy')
  expect(await db.length()).toBe(3)
  expect(await db.keys()).toEqual(['a', 'b', 'c'])
  expect(await db.key(1)).toBe('b')
  expect(await db.key(8)).toBeNull()
  expect(await db.key(-1)).toBeNull()
  await expect(db.key(0.2)).rejects.toThrow()
  const seen: string[] = []
  expect(
    await db.iterate((v, k, n) => {
      seen.push(k)
      if (v === null && n === 2) return false
    }),
  ).toBe(false)
  expect(seen).toEqual(['a', 'b'])
  expect(await db.iterate(() => undefined)).toBeUndefined()
  await expect(
    db.iterate(() => {
      throw Error('iterator')
    }),
  ).rejects.toThrow('iterator')
  await expect(db.setItem('bad', () => {}, cb)).rejects.toThrow()
  expect(cb.mock.lastCall?.[0].name).toBe('DataCloneError')
  await db.removeItem('c')
  await db.clear()
  expect(await db.keys()).toEqual([])
  db.close()
})
test('multiple stores, non-creating preflight, targeted drops, re-open', async () => {
  const n = name(),
    a = createInstance({ name: n }),
    b = a.createInstance({ name: n, storeName: 'second', version: 4 })
  const guard = createInstance({ name: n, storeName: 'absent', existingOnly: true })
  await expect(guard.ready()).rejects.toThrow()
  await a.setItem('1', 'a')
  await expect(guard.ready()).rejects.toMatchObject({ name: 'NotFoundError' })
  await b.setItem('1', 'b')
  const cb = vi.fn()
  await a.dropInstance(cb)
  expect(cb).toHaveBeenCalledOnce()
  expect(await a.getItem('1')).toBeNull()
  expect(await b.getItem('1')).toBe('b')
  await b.dropInstance({ name: n, storeName: 'absent' })
  await Promise.all([b.setItem('z', 0), a.dropInstance({ name: n })])
  expect(await b.length()).toBe(0)
  guard.close()
  a.close()
  b.close()
})
test('external upgrades yield the handle, blocked callbacks, forced abort', async () => {
  const n = name(),
    db = createStore({ name: n })
  await db.set('old', true)
  const outside = await new Promise<IDBDatabase>((resolve) => {
    const req = indexedDB.open(n, 2)
    req.onsuccess = () => resolve(req.result)
  })
  const onBlocked = vi.fn(() => outside.close())
  const b = createStore({ name: n, storeName: 'new', onBlocked })
  await b.count()
  expect(onBlocked).toHaveBeenCalledWith(n)
  expect(await db.get('old')).toBe(true)
  const e = engine({ name: n })
  await expect(
    e.submit('readonly', (s) => {
      s.transaction.abort()
      return () => 0
    }),
  ).rejects.toMatchObject({ name: 'AbortError' })
  await expect(
    e.submit('readonly', () => () => {
      throw Error('result')
    }),
  ).rejects.toThrow('result')
  e.close()
  db.close()
  b.close()
  const handle = await new Promise<IDBDatabase>((resolve) => {
    const req = indexedDB.open(n)
    req.onsuccess = () => resolve(req.result)
  })
  await drop(n, undefined, () => handle.close())
})
test('any number of upgrades by other pages cannot exhaust a new store or a removal', async () => {
  const n = name()
  const first = createStore({ name: n, storeName: 'first' })
  await first.set('a', 1)
  const native = indexedDB.open.bind(indexedDB)
  let rivals = 0,
    limit = 30
  const open = vi.spyOn(indexedDB, 'open').mockImplementation((id, version) => {
    if (version !== undefined && rivals < limit) {
      // Another page wins the race for this version and moves past it.
      const request = native(id, version + 1)
      const store = 'rival' + rivals++
      request.onupgradeneeded = () => request.result.createObjectStore(store)
      request.onsuccess = () => request.result.close()
    }
    return native(id, version)
  })
  try {
    const late = createStore({ name: n, storeName: 'late' })
    await late.set('b', 2)
    expect(rivals).toBe(30)
    expect(await late.get('b')).toBe(2)
    limit = 60
    await drop(n, 'late')
    expect(rivals).toBe(60)
    expect(await first.get('a')).toBe(1)
    late.close()
    first.close()
  } finally {
    open.mockRestore()
  }
  const guard = createInstance({ name: n, storeName: 'late', existingOnly: true })
  await expect(guard.ready()).rejects.toMatchObject({ name: 'NotFoundError' })
  guard.close()
})
test('a value that the browser refuses rejects in every kind of write and leaves the store usable', async () => {
  const n = name()
  const db = createStore<Record<string, unknown>>({ name: n })
  const lf = createInstance({ name: n, storeName: 'lf' })
  await db.setMany([
    ['a', 'old'],
    ['b', 'old'],
  ])
  await lf.setItem('a', 'old')
  privateWindow()
  const file = new Blob(['hello']),
    refused = { name: 'UnknownError' }
  for (const value of [file, { file }, new Set([file])]) {
    await expect(db.set('a', value)).rejects.toMatchObject(refused)
    await expect(db.update('a', () => value)).rejects.toMatchObject(refused)
    await expect(db.setMany([['a', value]])).rejects.toMatchObject(refused)
    for (const entries of [
      ['new', value, 'new'],
      [value, 'new', value],
      ['new', 'new', value, value],
    ])
      await expect(
        db.setMany(entries.map((entry, i) => ['abcd'[i], entry] as const)),
      ).rejects.toMatchObject(refused)
    // Keys out of order and repeated keys take another path.
    await expect(
      db.setMany([
        ['b', 'new'],
        ['a', 'skipped'],
        ['a', value],
      ]),
    ).rejects.toMatchObject(refused)
  }
  await expect(lf.setItem('a', { file })).rejects.toMatchObject(refused)
  await lf.setItem('file', file)
  expect(await (await lf.getItem<Blob>('file'))!.text()).toBe('hello')
  expect(await lf.getItem('a')).toBe('old')
  expect(await db.entries()).toEqual([
    ['a', 'old'],
    ['b', 'old'],
  ])
  db.close()
  lf.close()
})
test('an atomic group with a refused value rolls back, whatever else it does', async () => {
  const db = createStore<Record<string, unknown>>({ name: name(), batching: 'atomic' })
  await Promise.all([db.set('a', 'old'), db.set('b', 'old')])
  privateWindow()
  const file = new Blob(['hello'])
  const groups = [
    () => [db.set('a', 'new'), db.set('b', { file })],
    () => [db.delete('a'), db.set('b', file)],
    () => [db.set('a', file), db.delete('b'), db.set('c', file)],
  ]
  for (const group of groups) {
    for (const result of await Promise.allSettled(group()))
      expect(result).toMatchObject({ status: 'rejected', reason: { name: 'UnknownError' } })
    expect(await db.getMany(['a', 'b', 'c'])).toEqual(['old', 'old', undefined])
  }
  db.close()
})
test('files in a batch wait for the request before them and keep their order', async () => {
  for (const batching of ['independent', 'atomic'] as const) {
    const db = createStore<Record<string, unknown>>({ name: name(), batching })
    await db.count()
    vi.stubGlobal('navigator', { vendor: 'Apple Computer, Inc.' })
    try {
      const file = (text: string) => ({ file: new Blob([text]) })
      const text = async (key: string) => ((await db.get(key)) as { file: Blob }).file.text()
      await db.setMany([
        ['b', 1],
        ['a', file('first')],
        ['c', file('c')],
        ['d', 4],
        ['a', file('last')],
      ])
      expect(await text('a')).toBe('last')
      expect(await db.keys()).toEqual(['a', 'b', 'c', 'd'])
      await Promise.all([db.set('a', 1), db.delete('b'), db.set('a', file('later')), db.delete('c')])
      expect(await text('a')).toBe('later')
      expect(await db.keys()).toEqual(['a', 'd'])
      await expect(
        db.setMany([
          ['a', 1],
          ['b', file('undone')],
          ['c', () => {}],
        ]),
      ).rejects.toMatchObject({ name: 'DataCloneError' })
      expect(await db.keys()).toEqual(['a', 'd'])
    } finally {
      vi.unstubAllGlobals()
      db.close()
    }
  }
})
test('an early commit is only for a single write, so a failure can undo a batch', async () => {
  const db = createStore<Record<string, unknown>>({ name: name(), batching: 'atomic' })
  await db.count()
  const commit = vi.spyOn(IDBTransaction.prototype, 'commit')
  const commits = async (work: () => Promise<unknown>) => {
    commit.mockClear()
    await work()
    return commit.mock.calls.length
  }
  try {
    expect(await commits(() => db.set('a', 1))).toBe(1)
    expect(await commits(() => db.update('a', () => 2))).toBe(1)
    expect(await commits(() => db.delete('a'))).toBe(1)
    expect(await commits(() => db.clear())).toBe(1)
    expect(await commits(() => Promise.all([db.set('a', 1), db.set('b', 1)]))).toBe(0)
    expect(await commits(() => Promise.all([db.set('a', 1), db.delete('b')]))).toBe(0)
    expect(
      await commits(() =>
        db.setMany([
          ['a', 1],
          ['b', 1],
        ]),
      ),
    ).toBe(0)
    expect(await commits(() => db.deleteMany(['a', 'b']))).toBe(0)
  } finally {
    commit.mockRestore()
    db.close()
  }
})
test('an abort by the browser keeps its reason, whatever it tells the pending requests', async () => {
  const n = name()
  const stores = [createStore({ name: n }), createInstance({ name: n, storeName: 'lf' })] as const
  await stores[0].set('a', 'old')
  await stores[1].setItem('a', 'old')
  const { put } = IDBObjectStore.prototype
  const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    value,
    key,
  ) {
    const request = put.call(this, value, key)
    const tx = this.transaction as any
    queueMicrotask(() => tx._abort('QuotaExceededError'))
    return request
  })
  try {
    const full = { name: 'QuotaExceededError' }
    await expect(stores[0].set('a', 'new')).rejects.toMatchObject(full)
    await expect(stores[1].setItem('a', 'new')).rejects.toMatchObject(full)
  } finally {
    spy.mockRestore()
  }
  expect(await stores[0].get('a')).toBe('old')
  expect(await stores[1].getItem('a')).toBe('old')
  for (const store of stores) store.close()
})
test('a cache replaces a value without a request ahead of a file', async () => {
  const cache = createCache<unknown>({ name: name() })
  await cache.set('a', 'old')
  privateWindow()
  await expect(cache.set('a', new Blob(['hello']))).rejects.toMatchObject({ name: 'UnknownError' })
  expect(await cache.get('a')).toBe('old')
  expect(await cache.stats()).toEqual({ count: 1, bytes: 5 })
  await cache.set('a', 'longer')
  expect(await cache.stats()).toEqual({ count: 1, bytes: 8 })
  await cache.set('a', 'gone', { ttl: 0 })
  expect(await cache.get('a')).toBeUndefined()
  expect(await cache.stats()).toEqual({ count: 0, bytes: 0 })
  cache.close()
})
test('reserved cache database cannot be targeted', async () => {
  expect(() => createStore({ name: 'quarkstore-cache:any' })).toThrow()
  await expect(drop('quarkstore-cache:any')).rejects.toThrow()
})
