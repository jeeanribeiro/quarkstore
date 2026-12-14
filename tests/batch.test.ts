import { expect, test, vi } from 'vitest'
import { createStore } from '../packages/quarkstore/src/index.js'

const keys = Array.from({ length: 80 }, (_, n) => 'item-' + n)
const options = () => ({ name: crypto.randomUUID(), batching: 'atomic' as const })

test('bulk and adjacent reads use a bounded key probe and one value request for a dense range', async () => {
  const db = createStore(options())
  const list = [...keys, '', 'á', '🧪', '__proto__', 'z'].reverse()
  await db.setMany(list.slice(3).map((k) => [k, { value: k }]))
  const get = vi.spyOn(IDBObjectStore.prototype, 'get')
  const scan = vi.spyOn(IDBObjectStore.prototype, 'getAll')
  const probe = vi.spyOn(IDBObjectStore.prototype, 'getAllKeys')
  try {
    const expected = list.map((key, i) => (i < 3 ? undefined : { value: key }))
    expect(await db.getMany(list)).toEqual(expected)
    expect(await Promise.all(list.map((key) => db.get(key)))).toEqual(expected)
    expect(probe).toHaveBeenCalledTimes(2)
    expect(probe.mock.calls[0][1]).toBe(list.length + 1)
    expect(scan).toHaveBeenCalledTimes(2)
    expect(get).not.toHaveBeenCalled()
  } finally {
    get.mockRestore()
    scan.mockRestore()
    probe.mockRestore()
    db.close()
  }
})

test('sparse ranges never clone unrequested values, including when result length matches requested count', async () => {
  const db = createStore(options())
  await db.setMany(keys.map((k) => [k, k]))
  const scan = vi.spyOn(IDBObjectStore.prototype, 'getAll')
  try {
    const sparse = keys.filter((_, i) => i % 2 === 0)
    expect(await db.getMany(sparse)).toEqual(sparse)
    await db.deleteMany(keys.slice(0, 60))
    expect(await db.getMany(sparse)).toEqual(sparse.map((k, i) => (i < 30 ? undefined : k)))
    expect(scan).not.toHaveBeenCalled()
  } finally {
    scan.mockRestore()
    db.close()
  }
})
test('duplicate object results stay independent and invalid groups roll back', async () => {
  const db = createStore(options())
  await db.set(keys[0], { a: 1 })
  const list = [...keys, keys[0]]
  const got = await db.getMany(list)
  expect(got[0]).not.toBe(got.at(-1))
  expect(got[0]).toEqual(got.at(-1))
  await expect(db.getMany([...keys, 0 as never])).rejects.toThrow('string')
  const invalid = await Promise.allSettled([...keys.map((k) => db.get(k)), db.get(false as never)])
  expect(invalid.every((r) => r.status === 'rejected')).toBe(true)
  db.close()
})
test('large gets respect write and mixed-operation barriers and failures', async () => {
  const db = createStore(options())
  await db.set('item-1', 'before')
  const before = Promise.all(keys.map((k) => db.get(k)))
  const write = db.set('item-1', 'after')
  const after = Promise.all(keys.map((k) => db.get(k)))
  expect((await before)[1]).toBe('before')
  await write
  expect((await after)[1]).toBe('after')
  const mixed = await Promise.all([db.has(keys[1]), ...keys.map((k) => db.get(k))])
  expect(mixed[0]).toBe(true)
  const fail = vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementationOnce(() => {
    throw Error('scan failed')
  })
  try {
    await expect(db.getMany(keys)).rejects.toThrow('scan failed')
  } finally {
    fail.mockRestore()
  }
  expect(await db.getMany(keys)).toHaveLength(80)
  db.close()
})
test('independent transactions still isolate clone failures even in a large synchronous burst', async () => {
  const db = createStore({ name: crypto.randomUUID() })
  const writes = await Promise.allSettled(keys.map((k, i) => db.set(k, i === 15 ? () => null : i)))
  expect(writes.filter((r) => r.status === 'rejected')).toHaveLength(1)
  expect(await db.count()).toBe(79)
  expect(await db.has(keys[15])).toBe(false)
  db.close()
})
