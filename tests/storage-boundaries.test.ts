import { expect, test, vi } from 'vitest'
import { createBatchWriter } from '../packages/idb-keyval/src/batch.js'
import { createInstance, INDEXEDDB, LOCALSTORAGE } from '../packages/localforage/src/index.js'

test('worker writer ignores stale replies and never silently retries an ambiguous dispatch', async () => {
  const worker = { postMessage: vi.fn(), terminate: vi.fn() } as unknown as Worker
  const writer = createBatchWriter(crypto.randomUUID(), 'files', () => worker)
  const entries = [
    ['a', 1],
    ['b', 2],
  ] as const
  try {
    expect(await writer.write([entries[0]])).toEqual([{ status: 'fulfilled', value: undefined }])
    const result = writer.write(entries)
    const reply = (data: any) => worker.onmessage!({ data } as MessageEvent)
    reply({ id: 99, results: [] })
    reply({ id: 1 })
    await expect(result).rejects.toThrow('Missing batch result')
    vi.mocked(worker.postMessage).mockImplementationOnce(() => {
      throw new Error('disconnected')
    })
    await expect(writer.write(entries)).rejects.toThrow('disconnected')
    vi.mocked(worker.postMessage).mockImplementationOnce(() => {
      throw new DOMException('closed', 'InvalidStateError')
    })
    await expect(writer.write(entries)).rejects.toMatchObject({ name: 'InvalidStateError' })
  } finally {
    writer.close()
  }
  expect(worker.terminate).toHaveBeenCalledOnce()
})

test('localForage driver selection, storage denial and deferred callbacks', async () => {
  const instance = createInstance({ name: crypto.randomUUID(), driver: 'missing' })
  expect(instance.driver()).toBeNull()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  try {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw Error('denied')
      },
    })
    expect(instance.supports(LOCALSTORAGE)).toBe(false)
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
  expect(instance.config({ existingOnly: true })).toBe(true)
  expect(instance.driver()).toBe(INDEXEDDB)
  const error = vi.fn()
  await expect(instance.getDriver('missing', undefined, error)).rejects.toThrow('Driver not found')
  expect(error).toHaveBeenCalledOnce()
  instance.close()
  const other = createInstance({ name: crypto.randomUUID(), driver: INDEXEDDB })
  const writing = other.setItem('a', 2)
  await expect(other.setDriver(INDEXEDDB)).rejects.toThrow('pending')
  await writing
  const success = vi.fn()
  await other.dropInstance({ name: crypto.randomUUID(), storeName: 'nothing' })
  await other.dropInstance({ name: other.config('name'), storeName: 'missing' })
  await other.dropInstance(success)
  expect(success).toHaveBeenCalledOnce()
  other.close()
  const broken = createInstance({ name: crypto.randomUUID(), driver: INDEXEDDB })
  vi.spyOn(broken, '_initStorage').mockRejectedValueOnce(Error('offline'))
  await expect(broken.ready()).rejects.toThrow()
  expect(broken.driver()).toBeNull()
  broken.close()
})

test('range hints expire after unrelated keys disappear and long keys are never retained', async () => {
  const db = createInstance({ name: crypto.randomUUID(), driver: INDEXEDDB })
  const ids = Array.from({ length: 10 }, (_, i) => String(i))
  try {
    await Promise.all(ids.map((id) => db.setItem(id, id)))
    const read = (names: string[]) => Promise.all(names.map((k) => db.getItem(k)))
    expect(await read(ids.slice(0, 4))).toEqual(ids.slice(0, 4))
    await db.setItem('3a', 'skip')
    const probe = vi.spyOn(IDBObjectStore.prototype, 'getAllKeys')
    try {
      expect(await read(ids)).toEqual(ids)
      await db.removeItem('3a')
      for (let i = 0; i < 31; i++) expect(await read(ids)).toEqual(ids)
      expect(probe).toHaveBeenCalledTimes(1)
      expect(await read(ids)).toEqual(ids)
      expect(probe).toHaveBeenCalledTimes(2)
      await db.setItem('3' + 'a'.repeat(128), 'skip')
      expect(await read(ids)).toEqual(ids)
      expect(await read(ids)).toEqual(ids)
      expect(probe).toHaveBeenCalledTimes(4)
    } finally {
      probe.mockRestore()
    }
  } finally {
    db.close()
  }
})
