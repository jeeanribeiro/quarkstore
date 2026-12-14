import { test, expect, type Page } from '@playwright/test'
import { resolve } from 'node:path'
declare global {
  var QuarkStore: typeof import('../../packages/quarkstore/src/index.js')
  var QuarkStoreCompat: typeof import('../../packages/quarkstore/src/compat.js')
  var QuarkStoreCache: typeof import('../../packages/quarkstore/src/cache.js')
  var QuarkStoreSync: typeof import('../../packages/quarkstore/src/sync.js')
  var localforage: typeof import('localforage')
  interface Window {
    shared: ReturnType<typeof QuarkStoreSync.createSyncedStore<Record<string, unknown>>>
    events: string[]
  }
}
async function openPage(page: Page) {
  await page.route('**/blank.html', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Test</title>' }),
  )
  await page.goto('/blank.html', { waitUntil: 'domcontentloaded' })
  for (const s of ['', '.compat', '.cache', '.sync', '.devtools'])
    await page.addScriptTag({ path: resolve('packages/quarkstore/dist/quarkstore' + s + '.global.js') })
}
test.beforeEach(async ({ page }) => openPage(page))
test('sparse reads and repeated writes save native requests without hiding failures', async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const db = QuarkStore.createStore({ batching: 'atomic' })
    const peer = QuarkStore.createStore()
    const keys = Array.from({ length: 80 }, (_, i) => 'file-' + String(i).padStart(3, '0'))
    const records = Array.from({ length: 160 }, (_, i) => [keys[i % keys.length], String(i)] as const)
    let puts = 0,
      probes = 0
    const proto = IDBObjectStore.prototype
    const put = proto.put,
      probe = proto.getAllKeys
    proto.put = function (...args) {
      puts++
      return put.apply(this, args)
    }
    proto.getAllKeys = function (...args) {
      probes++
      return probe.apply(this, args)
    }
    try {
      await db.setMany(records)
      const explicit = puts
      puts = 0
      await Promise.all(records.map(([k, v]) => db.set(k, v)))
      const grouped = puts
      const even = keys.filter((_, i) => i % 2 === 0)
      const first = await db.getMany(even)
      const failed = await Promise.allSettled([db.set(keys[0], () => null), db.set(keys[0], 'lost')])
      const previous = await db.get(keys[0])
      await peer.set(keys[0], 'other')
      const fresh = await Promise.all(even.map((k) => db.get(k)))
      return { explicit, grouped, probes, failed: failed.map((v) => v.status), previous, first, fresh }
    } finally {
      proto.put = put
      proto.getAllKeys = probe
      db.close()
      peer.close()
    }
  })
  const expected = Array.from({ length: 40 }, (_, i) => String(80 + 2 * i))
  expect(result).toEqual({
    explicit: 80,
    grouped: 80,
    probes: 0,
    failed: ['rejected', 'rejected'],
    previous: '80',
    first: expected,
    fresh: ['other', ...expected.slice(1)],
  })
})

test('bulk reads preserve ordering, holes, clone identity, sparse keys and transaction boundaries', async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const db = QuarkStore.createStore({ batching: 'atomic' })
    const keys = Array.from({ length: 70 }, (_, i) => 'k' + i)
    await db.setMany(keys.map((k, i) => [k, { i }]))
    const shuffled = ['zzz', ...keys].reverse()
    const read = await db.getMany(shuffled)
    const duplicates = await db.getMany([...keys, keys[0]])
    const before = Promise.all(keys.map((k) => db.get(k)))
    const write = db.set('k0', { i: 100 })
    const after = Promise.all(keys.map((k) => db.get(k)))
    const sparse = await db.getMany(keys.filter((_, i) => i % 2 === 1))
    const [old, _, fresh] = await Promise.all([before, write, after])
    db.close()
    return {
      reversed: read.map((v) => (v as { i: number } | undefined)?.i),
      different: duplicates[0] !== duplicates.at(-1),
      old: old[0],
      fresh: fresh[0],
      sparse,
    }
  })
  expect(result.reversed).toEqual([...Array.from({ length: 70 }, (_, i) => 69 - i), undefined])
  expect(result.different).toBe(true)
  expect(result.old).toEqual({ i: 0 })
  expect(result.fresh).toEqual({ i: 100 })
  expect(result.sparse).toEqual(Array.from({ length: 35 }, (_, i) => ({ i: i * 2 + 1 })))
})
test('global builds, default isolation, ordering, grouped failure, atomic update', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const db = QuarkStore.createStore(),
      batch = QuarkStore.createStore({ batching: 'atomic' })
    const status = async (s: typeof db, k: string) =>
      (await Promise.allSettled([s.set(k, 1), s.set('invalid', () => {})])).map((r) => r.status)
    const states = [await status(db, 'ok'), await status(batch, 'cancelled')]
    const order = await Promise.all([
      batch.set('x', 1),
      batch.get('x'),
      batch.set('x', 2),
      batch.get('x'),
    ])
    await Promise.all(Array.from({ length: 25 }, () => db.update('count', (v) => Number(v ?? 0) + 1)))
    const data = await db.getMany(['ok', 'cancelled', 'count'])
    db.close()
    batch.close()
    return { states, order: order.filter(Number.isFinite), data }
  })
  expect(result.states).toEqual([
    ['fulfilled', 'rejected'],
    ['rejected', 'rejected'],
  ])
  expect(result.order).toEqual([1, 2])
  expect(result.data).toEqual([1, undefined, 25])
})
test('real localForage 1.10 ↔ compat: blobs, buffers, dates and callbacks', async ({ page }) => {
  await page.addScriptTag({ path: resolve('node_modules/localforage/dist/localforage.js') })
  const result = await page.evaluate(async () => {
    const o = { name: 'shared', storeName: 'items', driver: localforage.INDEXEDDB }
    const old = localforage.createInstance(o)
    await old.setItem('date', new Date(120000))
    await old.setItem('bytes', new Uint8Array([1, 3]))
    await old.setItem('blob', new Blob(['hello'], { type: 'text/plain' })).catch((e) => {
      throw Error('Original LF: ' + e)
    })
    const db = QuarkStoreCompat.createInstance({ ...o, existingOnly: true })
    await db.ready()
    const date = await db.getItem<Date>('date'),
      bytes = await db.getItem<Uint8Array>('bytes')
    const blob = await db.getItem<Blob>('blob')
    let cb = ''
    await db.setItem('draft', 'ok', (err, v) => {
      if (!err) cb = v
    })
    await db.setItem('fresh', new Blob(['new'])).catch((e) => {
      throw Error('Compat write: ' + e)
    })
    await db.setItem('null', null)
    const fresh = await old.getItem<Blob>('fresh')
    const result = [
      date?.getTime(),
      bytes?.[1],
      await blob?.text(),
      await old.getItem('draft'),
      await fresh?.text(),
      cb,
      await old.getItem('null'),
    ]
    db.close()
    await old.dropInstance({ name: o.name })
    return result
  })
  expect(result).toEqual([120000, 3, 'hello', 'ok', 'new', 'ok', null])
})
test('offline manifests, 8-method client and sequential settings patterns', async ({ page }) => {
  expect(
    await page.evaluate(async () => {
      const root = QuarkStoreCompat.default
      const a = root.createInstance({ name: 'media', storeName: 'manifests' })
      const b = root.createInstance({ name: 'media', storeName: 'chunks' })
      await a.setItem('video', { id: 42 })
      await b.setItem('chunk', new ArrayBuffer(32))
      await b.dropInstance()
      const alive = await a.getItem<{ id: number }>('video')
      await a.setItem('z', true)
      const out = []
      for (const k of await a.keys()) out.push(await a.getItem(k))
      const key = await a.key(0)
      const first = await a.iterate((_, k, n) => [k, n])
      await a.removeItem('z')
      const count = await a.length()
      await a.clear()
      const result = [alive?.id, await b.length(), out, key, first, count, await a.length()]
      a.close()
      b.close()
      return result
    }),
  ).toEqual([42, 0, [{ id: 42 }, true], 'video', ['video', 1], 1, 0])
})
test('two tabs observe commits once, unsubscribe and upgrade without blocking', async ({
  page,
  context,
}) => {
  const peer = await context.newPage()
  await openPage(peer)
  for (const tab of [page, peer])
    await tab.evaluate(async () => {
      window.shared = QuarkStoreSync.createSyncedStore({ name: 'shared' })
      window.events = []
      const off = window.shared.watch('count', (e) => {
        window.events.push(e.type)
        off()
      })
      await window.shared.count()
    })
  await page.evaluate(async () => {
    const s = window.shared
    await s.set('count', () => {}).catch(() => {})
    await s.set('count', 1)
    await s.set('count', 2)
  })
  await expect.poll(() => peer.evaluate(() => window.events)).toEqual(['set'])
  await peer.evaluate(async () => {
    const another = QuarkStore.createStore({ name: 'shared', storeName: 'other' })
    await another.set('ok', true)
    another.close()
  })
  await Promise.all(
    [page, peer].map((tab) =>
      tab.evaluate(async () => {
        await Promise.all(
          Array.from({ length: 10 }, () => window.shared.update('count', (v) => Number(v) + 1)),
        )
      }),
    ),
  )
  expect(await page.evaluate(() => window.shared.get('count'))).toBe(22)
  for (const tab of [page, peer])
    expect(
      await tab.evaluate(() => {
        window.shared.close()
        return window.events
      }),
    ).toEqual(['set'])
})
test('close immediately after submission sends only committed notifications across tabs', async ({
  page,
  context,
}) => {
  const peer = await context.newPage()
  await openPage(peer)
  await peer.evaluate(() => {
    window.events = []
    window.shared = QuarkStoreSync.createSyncedStore({ name: 'close-drain' })
    window.shared.watch(null, (e) => window.events.push(e.keys.join(',')))
  })
  expect(
    await page.evaluate(async () => {
      const a = QuarkStoreSync.createSyncedStore({ name: 'close-drain' })
      const writes = Promise.allSettled([
        a.set('pending', 1),
        a.set('bad', () => {}),
        a.update('pending', () => 2),
      ])
      a.close()
      return (await writes).map((r) => r.status)
    }),
  ).toEqual(['fulfilled', 'rejected', 'fulfilled'])
  await expect.poll(() => peer.evaluate(() => window.events)).toEqual(['pending', 'pending'])
  expect(await peer.evaluate(() => window.shared.get('pending'))).toBe(2)
  await peer.evaluate(() => window.shared.close())
  await peer.close()
})
test('native cache expiry and rollback', async ({ page }) => {
  expect(
    await page.evaluate(async () => {
      const c = QuarkStoreCache.createCache({ maxEntries: 2, maxBytes: 10 })
      await c.set('a', 1)
      await c.set('b', 2)
      await c.get('a')
      await c.set('c', 3)
      const missing = await c.get('b')
      await c.set('a', 'too much data').catch(() => {})
      await c.set('c', 4, { ttl: 10 })
      await new Promise((resolve) => setTimeout(resolve, 30))
      const result = [missing, await c.get('a'), await c.get('c'), await c.stats()]
      c.close()
      return result
    }),
  ).toEqual([undefined, 1, undefined, { count: 1, bytes: 1 }])
})

test('idb-keyval default store shares string keys and preserves non-string keys', async ({ page }) => {
  await page.addScriptTag({ path: resolve('node_modules/idb-keyval/dist/umd.js') })
  const result = await page.evaluate(async () => {
    const kv = (window as Window & typeof globalThis & { idbKeyval: typeof import('idb-keyval') })
      .idbKeyval
    await kv.setMany([
      ['theme', 'dark'],
      ['n', 3],
      ['bytes', new Uint8Array([0, 255])],
      [7, 'number'],
      ['7', 'text'],
    ])
    const empty = QuarkStore.createStore()
    const db = QuarkStore.createStore({ name: 'keyval-store', storeName: 'keyval' })
    try {
      const wrongStore = await empty.has('theme')
      const initial = await db.getMany(['theme', 'missing', '7', 'theme'])
      const bytes = Array.from((await db.get('bytes')) as Uint8Array)
      const updated = await db.update('n', (n) => Number(n) + 1)
      await db.setMany([
        ['theme', 'light'],
        ['saved', { ok: true }],
      ])
      await db.deleteMany(['bytes'])
      const legacy = await kv.getMany(['theme', 'n', 'saved', 'bytes'])
      const invalid = await Promise.allSettled([db.get(7 as unknown as string)])
      return {
        wrongStore,
        initial,
        bytes,
        updated,
        legacy,
        invalid: invalid[0].status,
        numeric: await kv.get(7),
      }
    } finally {
      db.close()
      empty.close()
    }
  })
  expect(result).toEqual({
    wrongStore: false,
    initial: ['dark', undefined, 'text', 'dark'],
    bytes: [0, 255],
    updated: 4,
    legacy: ['light', 4, { ok: true }, undefined],
    invalid: 'rejected',
    numeric: 'number',
  })
})
