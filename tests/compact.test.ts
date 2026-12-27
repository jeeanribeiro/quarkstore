import { expect, test, vi } from 'vitest'
import * as stock from 'idb-keyval'
import * as tiny from '../packages/idb-keyval/src/compact.js'
import {
  createBatchWriter,
  preferBatchWorker,
  setManySettled,
} from '../packages/idb-keyval/src/batch.js'
import { createStore, get, getMany, promisifyRequest } from '../packages/idb-keyval/src/index.js'

const api: Pick<typeof stock, 'get' | 'set' | 'getMany' | 'setMany' | 'createStore'> = tiny
test('compact exports work with either provider and preserve structured keys and independent clones', async () => {
  const name = crypto.randomUUID()
  const small = api.createStore(name, 'records')
  const original = stock.createStore(name, 'records')
  const keys = [0, '0', new Date(35), ['a', 7], new Uint8Array([2, 3])]
  for (const [reader, writer] of [
    [original, small],
    [small, original],
  ]) {
    await tiny.setMany(
      keys.map((key, i) => [key, { i }]),
      writer,
    )
    const values = await tiny.getMany([...keys, 0, 'missing'], reader)
    expect(values).toEqual([...keys.map((_, i) => ({ i })), { i: 0 }, undefined])
    expect(values[0]).not.toBe(values[5])
    expect(await stock.get('0', reader)).toEqual({ i: 1 })
    await stock.set('back', 9, reader)
    expect(await tiny.get('back', writer)).toBe(9)
  }
  await tiny.setMany([], small)
  expect(await tiny.getMany([], small)).toEqual([])
})
test('compact rolls back failed writes, releases version changes and rejects an aborted custom transaction', async () => {
  const name = crypto.randomUUID(),
    store = tiny.createStore(name, 'files')
  await tiny.set('a', 1, store)
  await expect(
    tiny.setMany(
      [
        ['a', 2],
        ['b', () => 1],
      ],
      store,
    ),
  ).rejects.toMatchObject({ name: 'DataCloneError' })
  await expect(
    tiny.setMany(
      [
        ['a', 2],
        [NaN, 1],
      ],
      store,
    ),
  ).rejects.toMatchObject({ name: 'DataError' })
  await expect(
    tiny.set('a', 3, (mode, run) =>
      store(mode, (s) => {
        const promise = run(s)
        s.transaction.abort()
        return promise
      }),
    ),
  ).rejects.toBeDefined()
  const upgraded = await promisifyRequest(indexedDB.open(name, 2))
  upgraded.close()
  expect(await tiny.get('a', store)).toBe(1)
})
test('compact matches synchronous open failures and can retry the same provider', async () => {
  const denied = new DOMException('Storage is unavailable', 'SecurityError')
  for (const provider of [stock, tiny]) {
    const use = provider.createStore(crypto.randomUUID(), 'records')
    const open = vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => {
      throw denied
    })
    try {
      expect(() => provider.get('a', use)).toThrow(denied)
    } finally {
      open.mockRestore()
    }
    await provider.set('a', 1, use)
    expect(await provider.get('a', use)).toBe(1)
  }
})

test('compact retries asynchronous open failures and rejects constraint failures', async () => {
  const name = crypto.randomUUID(),
    store = tiny.createStore(name, 'files')
  const request = indexedDB.open(name, 2)
  request.onupgradeneeded = () =>
    request.result.createObjectStore('files').createIndex('code', 'code', { unique: true })
  const db = await promisifyRequest(request)
  db.close()
  const actuallyOpen = indexedDB.open.bind(indexedDB)
  const open = vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => {
    return actuallyOpen(name, 1)
  })
  try {
    await expect(tiny.get('x', store)).rejects.toMatchObject({ name: 'VersionError' })
  } finally {
    open.mockRestore()
  }
  await expect(
    tiny.setMany(
      [
        ['a', { code: 1 }],
        ['b', { code: 1 }],
      ],
      store,
    ),
  ).rejects.toMatchObject({ name: 'ConstraintError' })
  expect(await tiny.get('a', store)).toBeUndefined()
})

test('serial submission keeps one transaction, aborts late errors and never replays them', async () => {
  vi.stubGlobal('window', { WebKitPoint: class {} })
  vi.stubGlobal('navigator', { platform: 'Win32' })
  const use = createStore(crypto.randomUUID(), 'files')
  const entries = Array.from({ length: 48 }, (_, i) => [String(i), i] as const)
  const opened = vi.spyOn(IDBDatabase.prototype, 'transaction')
  const { put } = IDBObjectStore.prototype
  const failure = new Error('interrupted')
  const puts = vi.spyOn(IDBObjectStore.prototype, 'put')
  try {
    expect(preferBatchWorker()).toBe(true)
    expect((await setManySettled(entries, use)).every((x) => x.status === 'fulfilled')).toBe(true)
    expect(opened).toHaveBeenCalledTimes(1)
    puts.mockImplementation(function (this: IDBObjectStore, value, key) {
      if (key === '1') throw failure
      return put.call(this, value, key)
    })
    puts.mockClear()
    await expect(
      setManySettled(
        [
          ['0', 99],
          ['1', 98],
        ],
        use,
      ),
    ).rejects.toBe(failure)
    expect(puts).toHaveBeenCalledTimes(2)
    puts.mockRestore()
    expect(await getMany(['0', '1'], use)).toEqual([0, 1])
    const result = await setManySettled(
      [
        ['0', 10],
        ['1', () => 0],
        ['2', 12],
      ],
      use,
    )
    expect(result.map((x) => x.status)).toEqual(['fulfilled', 'rejected', 'fulfilled'])
    expect(await get('1', use)).toBe(1)
  } finally {
    puts.mockRestore()
    opened.mockRestore()
    vi.unstubAllGlobals()
  }
})
test('worker routes replies, never retries ambiguous outcomes, and closes pending requests', async () => {
  const worker = { postMessage: vi.fn(), terminate: vi.fn() } as unknown as Worker
  const writer = createBatchWriter(crypto.randomUUID(), 'files', () => worker)
  const pairs = [
    ['first', 2],
    ['last', 4],
  ] as const
  const a = writer.write(pairs),
    b = writer.write(pairs)
  const send = (data: unknown) => worker.onmessage!.call(worker, new MessageEvent('message', { data }))
  send({ id: 2, results: [{ status: 'fulfilled' }, { status: 'fulfilled' }] })
  send({ id: 1, error: { message: 'full', name: 'QuotaExceededError' } })
  await expect(a).rejects.toMatchObject({ name: 'QuotaExceededError' })
  await expect(b).resolves.toHaveLength(2)
  expect(await get('first', writer.store)).toBeUndefined()
  vi.mocked(worker.postMessage).mockImplementationOnce(() => {
    throw new DOMException('clone', 'DataCloneError')
  })
  const recovery = await writer.write([
    ['good', 3],
    ['bad', () => 0],
  ])
  expect(recovery.map((x) => x.status)).toEqual(['fulfilled', 'rejected'])
  expect(await get('good', writer.store)).toBe(3)
  const pending = writer.write(pairs)
  worker.onerror?.call(worker, new Event('error') as ErrorEvent)
  await expect(pending).rejects.toThrow(/confirmation/)
  await expect(writer.write(pairs)).rejects.toThrow(/closed/)
  expect(worker.terminate).toHaveBeenCalledOnce()
})
