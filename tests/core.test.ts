import { expect, test, vi } from 'vitest'
import { createStore } from '../packages/quarkstore/src/index.js'
import { createInstance, INDEXEDDB } from '../packages/quarkstore/src/compat.js'
import { engine, drop } from '../packages/quarkstore/src/engine.js'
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
test('reserved cache database cannot be targeted', async () => {
  expect(() => createStore({ name: 'quarkstore-cache:any' })).toThrow()
  await expect(drop('quarkstore-cache:any')).rejects.toThrow()
})
