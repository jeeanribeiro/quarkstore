import { expect, test, vi } from 'vitest'
import { createStore } from '../packages/quarkstore/src/index.js'
import { createSyncedStore } from '../packages/quarkstore/src/sync.js'

const fresh = () => ({ name: crypto.randomUUID(), batching: 'atomic' as const })
const series = Array.from({ length: 100 }, (_, i) => 'doc-' + String(i).padStart(4, '0'))

test('strided requests skip the range probe on first use and preserve caller order', async () => {
  const db = createStore(fresh())
  await db.setMany(series.map((k) => [k, k]))
  const probe = vi.spyOn(IDBObjectStore.prototype, 'getAllKeys')
  const bulk = vi.spyOn(IDBObjectStore.prototype, 'getAll')
  try {
    const even = series.filter((_, i) => i % 2 === 0)
    expect(await db.getMany(even)).toEqual(even)
    const reverse = [...even].reverse()
    expect(await Promise.all(reverse.map((k) => db.get(k)))).toEqual(reverse)
    const suffixed = even.map((k) => k + '.json')
    await db.setMany(suffixed.map((k) => [k, k]))
    expect(await db.getMany(suffixed)).toEqual(suffixed)
    await db.deleteMany(suffixed)
    expect(probe).not.toHaveBeenCalled()
    expect(bulk).not.toHaveBeenCalled()
    await expect(
      db.getMany([...even.slice(0, 20), Symbol() as never, ...even.slice(21)]),
    ).rejects.toThrow('string')
    expect(await db.getMany(series)).toEqual(series)
    expect(bulk).toHaveBeenCalledTimes(1)
  } finally {
    probe.mockRestore()
    bulk.mockRestore()
    db.close()
  }
})

test('a gap only changes query choice, expires and never caches a value or hides a write', async () => {
  const options = fresh()
  const db = createStore(options),
    peer = createStore(options)
  const keys = series.map((_, i) => 'letter-' + String.fromCharCode(0x400 + i))
  const gap = keys[3] + '!'
  await peer.setMany([...keys, gap].map((k) => [k, k]))
  const probe = vi.spyOn(IDBObjectStore.prototype, 'getAllKeys')
  const bulk = vi.spyOn(IDBObjectStore.prototype, 'getAll')
  try {
    expect(await db.getMany(keys)).toEqual(keys)
    expect(probe).toHaveBeenCalledTimes(1)
    expect(bulk).not.toHaveBeenCalled()
    await peer.set(keys[0], 'fresh')
    await peer.delete(gap)
    const expected = ['fresh', ...keys.slice(1)]
    expect(await Promise.all(keys.map((k) => db.get(k)))).toEqual(expected)
    expect(probe).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 31; i++) expect(await db.getMany(keys)).toEqual(expected)
    expect(probe).toHaveBeenCalledTimes(2)
    expect(bulk).toHaveBeenCalledTimes(1)
    await peer.set(gap, 'new')
    expect(await db.getMany(keys)).toEqual(expected)
    expect(await db.getMany([...keys, gap])).toEqual([...expected, 'new'])
    expect(bulk).toHaveBeenCalledTimes(2)
  } finally {
    probe.mockRestore()
    bulk.mockRestore()
    db.close()
    peer.close()
  }
})

test('only redundant plain values compact within a single atomic set batch', async () => {
  const options = fresh()
  const db = createStore(options)
  const peer = createStore({ name: options.name })
  await db.count()
  const put = vi.spyOn(IDBObjectStore.prototype, 'put')
  const del = vi.spyOn(IDBObjectStore.prototype, 'delete')
  try {
    const pairs = Array.from({ length: 1000 }, (_, i) => ['item' + (i % 100), i] as const)
    await db.setMany(pairs)
    expect(put).toHaveBeenCalledTimes(100)
    expect(await db.getMany(['item0', 'item99'])).toEqual([900, 999])
    put.mockClear()
    await Promise.all(pairs.map(([k, i]) => db.set(k, i + 1)))
    expect(put).toHaveBeenCalledTimes(100)
    expect(await db.getMany(['item0', 'item99'])).toEqual([901, 1000])
    put.mockClear()
    await Promise.all([peer.set('a', 0), peer.set('a', 1), peer.set('a', 2)])
    expect(put).toHaveBeenCalledTimes(3)
    expect(await peer.get('a')).toBe(2)
    put.mockClear()
    await db.setMany([
      ['a', true],
      ['a', undefined],
      ['a', null],
      ['a', 'text'],
      ['a', 3],
    ])
    expect(put).toHaveBeenCalledTimes(1)
    await db.deleteMany(['a', 'item1', 'a', 'item1'])
    expect(del).toHaveBeenCalledTimes(2)
    expect(await db.has('a')).toBe(false)
    expect(await db.count()).toBe(99)
  } finally {
    put.mockRestore()
    del.mockRestore()
    db.close()
    peer.close()
  }
})

test('overwritten clone failures still abort, getters run and mixed operations keep their boundaries', async () => {
  const db = createStore(fresh())
  await db.set('a', 'before')
  await expect(
    db.setMany([
      ['a', 1],
      ['b', () => null],
      ['b', 2],
    ]),
  ).rejects.toMatchObject({ name: 'DataCloneError' })
  const status = await Promise.allSettled([db.set('a', 1), db.set('b', Symbol()), db.set('b', 3)])
  expect(status.every((s) => s.status === 'rejected')).toBe(true)
  expect(await db.getMany(['a', 'b'])).toEqual(['before', undefined])
  const get = vi.fn(() => 1)
  await db.setMany([
    [
      'a',
      {
        get value() {
          return get()
        },
      },
    ],
    ['a', 2],
  ])
  expect(get).toHaveBeenCalledTimes(1)
  await expect(
    db.setMany([
      ['a', 1],
      [Symbol() as never, 2],
    ]),
  ).rejects.toThrow('string')
  expect(
    await Promise.all([
      db.set('a', 3),
      db.get('a'),
      db.set('a', 4),
      db.delete('a'),
      db.set('a', 5),
      db.get('a'),
    ]),
  ).toEqual([undefined, 3, undefined, undefined, undefined, 5])
  db.close()
})

test('secondary indexes keep every write and enforce intermediate uniqueness', async () => {
  const options = fresh()
  const external = await new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open(options.name)
    r.onupgradeneeded = () =>
      r.result.createObjectStore('kv').createIndex('length', 'length', { unique: true })
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
  external.close()
  const db = createStore(options)
  await db.set('keep', 'one')
  await expect(
    db.setMany([
      ['b', 'two'],
      ['b', 'four'],
    ]),
  ).rejects.toMatchObject({ name: 'ConstraintError' })
  expect(await db.getMany(['keep', 'b'])).toEqual(['one', undefined])
  db.close()
})

test('observers receive original keys after completion and no events on rollback', async () => {
  const db = createSyncedStore(fresh())
  const seen: string[][] = []
  db.watch(null, (event) => seen.push(event.keys))
  const pairs: [string, number][] = [
    ['x', 1],
    ['x', 2],
  ]
  const write = db.setMany(pairs)
  pairs[1] = ['z', 4]
  expect(seen).toEqual([])
  await write
  await Promise.all([db.set('y', 1), db.set('y', 2)])
  await Promise.allSettled([db.set('x', () => null), db.set('x', 3)])
  expect(seen).toEqual([['x', 'x'], ['y'], ['y']])
  expect(await db.getMany(['x', 'y', 'z'])).toEqual([2, 2, undefined])
  db.close()
})
