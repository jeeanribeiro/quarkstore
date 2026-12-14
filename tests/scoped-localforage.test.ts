import { expect, test, vi, afterEach } from 'vitest'
import legacy from 'localforage'
import storage, {
  createInstance,
  INDEXEDDB,
  LOCALSTORAGE,
  WEBSQL,
  type Driver,
} from '../packages/localforage/src/index.js'

const unique = () => crypto.randomUUID()
const instance = () => createInstance({ name: unique(), driver: INDEXEDDB })

test('sibling stores reuse a compatible connection and release it independently', async () => {
  const name = unique()
  const store = (storeName: string) => createInstance({ name, storeName, driver: INDEXEDDB })
  const settings = store('settings')
  await settings.setItem('key', 'pref')
  const state = store('state')
  await state.setItem('key', 'last')
  const open = vi.spyOn(indexedDB, 'open')
  const sibling = store('settings')
  expect(await sibling.getItem('key')).toBe('pref')
  expect(await settings.getItem('key')).toBe('pref')
  expect(open).not.toHaveBeenCalled()
  const db = sibling._dbInfo.db
  const close = vi.spyOn(db, 'close')
  sibling.close()
  settings.close()
  expect(close).not.toHaveBeenCalled()
  expect(await state.getItem('key')).toBe('last')
  state.close()
  expect(close).toHaveBeenCalledTimes(1)
  await expect(sibling.getItem('key')).resolves.toBe('pref')
  expect(open).toHaveBeenCalledTimes(1)
  sibling.close()
})

test('store removal retires a shared connection and enforces existingOnly on reopen', async () => {
  const name = unique()
  const options = { name, storeName: 'notes', driver: INDEXEDDB }
  const owner = createInstance(options)
  await owner.setItem('key', 1)
  const existing = createInstance({ ...options, existingOnly: true })
  expect(await existing.getItem('key')).toBe(1)
  await owner.dropInstance()
  await expect(existing.getItem('key')).rejects.toMatchObject({ name: 'NotFoundError' })
  expect(await owner.getItem('key')).toBeNull()
  await owner.setItem('key', 2)
  expect(await existing.getItem('key')).toBe(2)
  existing.close()
  owner.close()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function memory() {
  const data = new Map<string, string>()
  const db = {
    key: (i: number) => [...data.keys()][i] ?? null,
    get length() {
      return data.size
    },
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, v: string) => data.set(key, v),
    removeItem: (key: string) => data.delete(key),
  }
  vi.stubGlobal('localStorage', db)
  return data
}

test('a retained configuration follows driver changes and cannot be reset after opening', async () => {
  memory()
  const db = instance()
  const config = db.config()
  expect(db.config({ name: 'test', storeName: 'my notes' })).toBe(true)
  expect(config.storeName).toBe('my_notes')
  expect(db.config('name')).toBe('test')
  expect(db.config({ version: 'oops' as any })).toBeInstanceOf(Error)
  expect(db.config({ version: 0 })).toBeInstanceOf(Error)
  await db.config({ driver: [WEBSQL, LOCALSTORAGE] })
  expect(config.driver).toBe(LOCALSTORAGE)
  expect(db.driver()).toBe(LOCALSTORAGE)
  await db.ready()
  expect(db.config({ storeName: 'later' })).toBeInstanceOf(Error)
  await expect(db.setDriver(WEBSQL)).rejects.toThrow('No available')
  expect(db.driver()).toBe(LOCALSTORAGE)
  await expect(db.ready()).rejects.toThrow('No available')
  await db.setDriver(INDEXEDDB)
  expect(config.driver).toBe(INDEXEDDB)
  await db.ready()
  db.close()
  expect(() => createInstance({ name: 'quarkstore-cache:reserved' })).toThrow('Reserved')
})

test('user drivers initialize in preference order, use instance context and can reject readiness', async () => {
  const db = instance()
  const idb = await db.getDriver(INDEXEDDB)
  await expect(db.getDriver('unknown')).rejects.toThrow('Driver not found')
  await expect(db.defineDriver({} as Driver)).rejects.toThrow('not compliant')
  await expect(
    db.defineDriver({ ...idb, _driver: 'invalid', dropInstance: 42 as any }),
  ).rejects.toThrow('not compliant')
  const failed = {
    ...idb,
    _driver: unique(),
    _initStorage: async () => {
      throw Error('unavailable')
    },
  }
  await db.defineDriver(failed)
  const name = unique()
  const custom: Driver = {
    ...idb,
    _driver: name,
    _support: async () => true,
    dropInstance: undefined,
    async _initStorage(options) {
      this._dbInfo = { name: options.name, values: new Map() }
    },
    async setItem(key, v) {
      this._dbInfo.values.set(key, v)
      return v
    },
    async getItem(key) {
      return this._dbInfo.values.get(key) ?? null
    },
  }
  await db.defineDriver(custom)
  await db.defineDriver({ ...custom, _driver: 'disabled', _support: false })
  expect(db.supports('disabled')).toBe(false)
  await db.setDriver(['disabled', failed._driver, name])
  const cb = vi.fn()
  await db.setItem('x', 'ok', cb)
  expect(cb).toHaveBeenCalledWith(null, 'ok')
  expect(db.driver()).toBe(name)
  expect(await db.getItem('x')).toBe('ok')
  await expect(db.dropInstance()).rejects.toThrow('not implemented')
  const failure = Error('unavailable')
  db.ready = () => Promise.reject(failure)
  await expect(db.clear(cb)).rejects.toBe(failure)
  expect(cb).toHaveBeenCalledWith(failure)
  db.close()
})

test('serializer preserves the original wire format in both directions', async () => {
  const previous = await legacy.getSerializer()
  const next = await storage.getSerializer()
  const encode = (api: any, value: any) =>
    new Promise<string>((resolve, reject) =>
      api.serialize(value, (text: string, error: unknown) => (error ? reject(error) : resolve(text))),
    )
  const bytes = new Uint8Array(35000).map((_, i) => i % 255)
  expect(next.stringToBuffer(next.bufferToString(bytes.buffer))).toEqual(bytes.buffer)
  for (const value of [
    null,
    false,
    1,
    'abc',
    { key: 'value' },
    bytes.buffer,
    new Int8Array([-1]),
    new Uint8Array([3]),
    new Uint8ClampedArray([2]),
    new Int16Array([3]),
    new Uint16Array([4]),
    new Int32Array([-1]),
    new Uint32Array([6]),
    new Float32Array([1.25]),
    new Float64Array([2.5]),
  ]) {
    const encoded = await encode(next, value)
    expect(encoded).toBe(await encode(previous, value))
    expect(next.deserialize(encoded)).toEqual(value)
    expect(previous.deserialize(encoded)).toEqual(value)
  }
  for (const type of ['text/plain', '']) {
    const encoded = await encode(next, new Blob(['data'], { type }))
    const copy = next.deserialize(encoded)
    expect(await copy.text()).toBe('data')
    expect(copy.type).toBe(type)
  }
  expect(await next.deserialize('__lfsc__:blobYQ==').text()).toBe('a')
  await expect(encode(next, new DataView(bytes.buffer))).rejects.toThrow('Unsupported')
  expect(() => next.deserialize('__lfsc__:xxxx')).toThrow('Unknown')
})

test('localStorage preserves namespaces, iteration, binary values and quota errors', async () => {
  const data = memory()
  const name = unique()
  const a = createInstance({ name, storeName: 'a', driver: LOCALSTORAGE })
  const b = createInstance({ name, storeName: 'b', driver: LOCALSTORAGE })
  await a.setItem('n', undefined)
  await b.setItem('x', 3)
  await a.setItem('bytes', new Uint8Array([7, 8]))
  expect(await a.getItem('n')).toBeNull()
  expect(await a.getItem('absent')).toBeNull()
  expect(await a.getItem('bytes')).toEqual(new Uint8Array([7, 8]))
  expect(await a.keys()).toEqual(['n', 'bytes'])
  expect(await a.length()).toBe(2)
  expect(await a.key(1)).toBe('bytes')
  expect(await a.key(10)).toBeNull()
  expect(await a.iterate((_, key, i) => (i === 2 ? key : undefined))).toBe('bytes')
  expect(await a.iterate(() => undefined)).toBeUndefined()
  await a.removeItem('n')
  expect(data.size).toBe(2)
  const cyclic: any = {}
  cyclic.self = cyclic
  await expect(a.setItem('bad', cyclic)).rejects.toThrow()
  await a.clear()
  expect(await b.getItem('x')).toBe(3)
  await b.dropInstance()
  expect(data.size).toBe(0)
  await a.setItem('a', 1)
  await b.dropInstance({ name })
  expect(data.size).toBe(0)
  vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => {
    throw new DOMException('full', 'QuotaExceededError')
  })
  await expect(a.setItem('first', 1)).rejects.toMatchObject({ name: 'QuotaExceededError' })
})

test('closed handles recover, blob probing is cached and reads respect write barriers', async () => {
  const db = instance()
  await db.ready()
  const opened = db._dbInfo.db
  const spy = vi.spyOn(opened, 'transaction')
  await db.setItem('a', new Blob(['a']))
  expect(spy).toHaveBeenCalledTimes(2)
  await db.setItem('b', new Blob(['b']))
  expect(spy).toHaveBeenCalledTimes(3)
  opened.close()
  const [a, b] = await Promise.all([db.getItem<Blob>('a'), db.getItem<Blob>('b')])
  expect(await a?.text()).toBe('a')
  expect(await b?.text()).toBe('b')
  const calls = vi.spyOn(db._dbInfo.db, 'transaction')
  const r = await Promise.all([db.getItem('x'), db.getItem('x'), db.setItem('x', 2), db.getItem('x')])
  expect(r).toEqual([null, null, 2, 2])
  expect(calls).toHaveBeenCalledTimes(3)
  expect(await db.key(0)).toBe('a')
  expect(await db.key(1)).toBe('b')
  expect(await db.key(-1)).toBeNull()
  expect(await db.key(20)).toBeNull()
  expect(await db.keys()).toEqual(['a', 'b', 'x'])
  expect(await db.length()).toBe(3)
  expect(await db.iterate((_, k, n) => (n === 2 ? k : undefined))).toBe('b')
  expect(await db.iterate(() => undefined)).toBeUndefined()
  await expect(
    db.iterate(() => {
      throw Error('stop')
    }),
  ).rejects.toThrow('stop')
  await db.removeItem('b')
  await db.clear()
  expect(await db.length()).toBe(0)
  db.close()
})

test('an absent blob detection store uses compatible encoded blobs', async () => {
  const name = unique()
  const req = indexedDB.open(name)
  req.onupgradeneeded = () => req.result.createObjectStore('records')
  await new Promise<void>((resolve, reject) => {
    req.onsuccess = () => {
      req.result.close()
      resolve()
    }
    req.onerror = reject
  })
  const db = createInstance({ name, storeName: 'records', existingOnly: true })
  await db.setItem('blob', new Blob(['hello'], { type: 'text/plain' }))
  const value = await db.getItem<Blob>('blob')
  expect(await value?.text()).toBe('hello')
  expect(value?.type).toBe('text/plain')
  db.close()
})

test('existingOnly never falls back, creates a store or upgrades a version', async () => {
  memory()
  const name = unique()
  const opts = { name, existingOnly: true }
  const db = createInstance(opts)
  await expect(db.ready()).rejects.toMatchObject({ name: 'AbortError' })
  expect((await indexedDB.databases()).some((d) => d.name === name)).toBe(false)
  const writer = createInstance({ name, version: 3 })
  await writer.setItem('x', 1)
  await expect(createInstance({ ...opts, storeName: 'wrong' }).ready()).rejects.toMatchObject({
    name: 'NotFoundError',
  })
  await expect(createInstance({ ...opts, version: 4 }).ready()).rejects.toMatchObject({
    name: 'NotFoundError',
  })
  expect((await indexedDB.databases()).find((d) => d.name === name)?.version).toBe(3)
  await expect(createInstance({ ...opts, driver: LOCALSTORAGE }).ready()).rejects.toThrow()
  const other = createInstance({ name, storeName: 'other' })
  await other.setItem('n', 1)
  expect(await writer.getItem('x')).toBe(1)
  await writer.dropInstance()
  expect(await other.getItem('n')).toBe(1)
  await other.dropInstance({ name })
  expect((await indexedDB.databases()).some((d) => d.name === name)).toBe(false)
  writer.close()
  other.close()
})

test('atomic mode is explicit and a close does not discard accepted writes', async () => {
  const name = unique()
  const a = createInstance({ name, batching: 'atomic' })
  const rejected = await Promise.allSettled([
    a.setItem('before', 1),
    a.setItem('bad', () => {}),
    a.removeItem('test'),
  ])
  expect(rejected.map((r) => r.status)).toEqual(['rejected', 'rejected', 'rejected'])
  expect(await a.getItem('before')).toBeNull()
  const b = createInstance({ name })
  const committed = Promise.allSettled([
    b.setItem('before', 1),
    b.setItem('bad', () => {}),
    b.setItem('after', 3),
  ])
  b.close()
  expect((await committed).map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled'])
  expect(await a.keys()).toEqual(['after', 'before'])
  a.close()
})

test('close during initialization cancels the old connection without invalidating a later open', async () => {
  const db = instance()
  const first = db.ready()
  db.close()
  const second = db.ready()
  await expect(first).rejects.toMatchObject({ name: 'AbortError' })
  await second
  await db.setItem('later', true)
  expect(await db.getItem('later')).toBe(true)
  db.close()
})
test('deleting a store is ordered after accepted writes and before later reads', async () => {
  const db = instance()
  await db.ready()
  const before = db.setItem('old', new Blob(['before']))
  const drop = db.dropInstance()
  const after = db.getItem('old')
  await Promise.all([before, drop])
  expect(await after).toBeNull()
  await db.setItem('new', 1)
  expect(await db.keys()).toEqual(['new'])
  db.close()
})
test('driver failures and denied storage cannot create an unintended fallback when pinned', async () => {
  const old = indexedDB
  const local = memory()
  vi.stubGlobal('indexedDB', undefined)
  expect(storage.supports(INDEXEDDB)).toBe(false)
  await expect(createInstance({ driver: INDEXEDDB }).ready()).rejects.toThrow('No available')
  const fallback = createInstance({ driver: [INDEXEDDB, LOCALSTORAGE] })
  await fallback.setItem('n', 1)
  expect(fallback.driver()).toBe(LOCALSTORAGE)
  expect(local.size).toBe(1)
  vi.stubGlobal('indexedDB', old)
  const probe = createInstance({ existingOnly: true })
  await expect(probe.getItem('n')).rejects.toMatchObject({ name: 'AbortError' })
  expect(local.size).toBe(1)
  probe.close()
  fallback.close()
})

test('dense and sparse reads preserve ordering, clones, missing values and write boundaries', async () => {
  const db = instance()
  const ids = Array.from({ length: 35 }, (_, i) => 's-' + i).reverse()
  await Promise.all(ids.map((id, i) => db.setItem(id, { i })))
  const values = vi.spyOn(IDBObjectStore.prototype, 'getAll')
  const probes = vi.spyOn(IDBObjectStore.prototype, 'getAllKeys')
  const request = (keys: string[]) => Promise.all(keys.map((k) => db.getItem<{ i: number }>(k)))
  const expected = ids.map((_, i) => ({ i }))
  expect(await request([...ids, 's-0.5'])).toEqual([...expected, null])
  expect(values).toHaveBeenCalledTimes(1)
  expect(probes).toHaveBeenCalledTimes(1)
  const copies = await request([...ids, ids[0]])
  expect(copies.at(-1)).toEqual(copies[0])
  expect(copies.at(-1)).not.toBe(copies[0])
  const other = createInstance({ name: db.config('name'), driver: INDEXEDDB })
  await other.setItem('s-0.5', new Uint8Array(1024 * 128))
  const before = request(ids)
  const write = db.setItem(ids[0], { i: -1 })
  const after = request(ids)
  expect(await before).toEqual(expected)
  await write
  expect(await after).toEqual([{ i: -1 }, ...expected.slice(1)])
  expect(values).toHaveBeenCalledTimes(1)
  expect(probes).toHaveBeenCalledTimes(2)
  await db.clear()
  expect(await request(ids.slice(0, 8))).toEqual(Array(8).fill(null))
  other.close()
  db.close()
})

test('a range failure rejects the queued reads and subsequent writes still commit', async () => {
  const db = instance()
  const failure = new Error('range failure')
  vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementationOnce(() => {
    throw failure
  })
  const reads = Promise.allSettled(Array.from({ length: 8 }, (_, i) => db.getItem(String(i))))
  const write = db.setItem('a', 1)
  for (const outcome of await reads) expect(outcome).toEqual({ status: 'rejected', reason: failure })
  await write
  expect(await db.getItem('a')).toBe(1)
  db.close()
})
