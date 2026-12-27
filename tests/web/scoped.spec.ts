import { expect, test, type Page } from '@playwright/test'
import { resolve } from 'node:path'

declare global {
  interface Window {
    scoped: {
      core: typeof import('../../packages/quarkstore/src/index.js')
      lf: typeof import('../../packages/localforage/src/index.js').default
      kv: typeof import('../../packages/idb-keyval/src/index.js')
    }
    batchApi: typeof import('../../packages/idb-keyval/src/batch.js')
    compactApi: typeof import('../../packages/idb-keyval/src/compact.js')
    original: typeof import('idb-keyval')
    oldLF: typeof import('localforage')
  }
}

async function prepare(page: Page) {
  const modules = {
    core: 'packages/core/dist/index.js',
    localforage: 'packages/localforage/dist/index.js',
    keyval: 'packages/idb-keyval/dist/index.js',
    original: 'node_modules/idb-keyval/dist/index.js',
  }
  await page.route('**/scoped.html', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Scoped packages</title>' }),
  )
  for (const [id, file] of Object.entries(modules)) {
    await page.route('**/' + id + '.mjs', (route) =>
      route.fulfill({ path: resolve(file), contentType: 'text/javascript' }),
    )
  }
  await page.route('**/store.js', (route) =>
    route.fulfill({
      path: resolve('packages/idb-keyval/dist/store.js'),
      contentType: 'text/javascript',
    }),
  )
  await page.goto('./scoped.html')
  await page.addScriptTag({ path: resolve('node_modules/localforage/dist/localforage.js') })
  await page.addScriptTag({
    type: 'module',
    content: `
    import * as core from './core.mjs'
    import lf from './localforage.mjs'
    import * as kv from './keyval.mjs'
    import * as original from './original.mjs'
    window.original = original
    window.oldLF = window.localforage
    window.scoped = { core, lf, kv }
  `,
  })
  await page.waitForFunction(() => !!window.scoped)
}

async function prepareBatches(page: Page) {
  for (const file of ['batch', 'index', 'batch-worker', 'compact']) {
    await page.route('**/' + file + '.js', (route) =>
      route.fulfill({
        path: resolve('packages/idb-keyval/dist/' + file + '.js'),
        contentType: 'text/javascript',
      }),
    )
  }
  await page.addScriptTag({
    type: 'module',
    content: `
    import * as batch from './batch.js'
    import * as compact from './compact.js'
    window.batchApi=batch
    window.compactApi=compact
  `,
  })
  await page.waitForFunction(() => !!window.compactApi)
}

test.beforeEach(({ page }) => prepare(page))

test('scoped core opens RC4 data and preserves independent transaction boundaries', async ({
  page,
}) => {
  await page.addScriptTag({ path: resolve('packages/quarkstore/dist/quarkstore.global.js') })
  expect(
    await page.evaluate(async () => {
      const old = QuarkStore.createStore()
      const db = window.scoped.core.createStore()
      try {
        await old.set('visit', 3)
        const count = await db.update('visit', (value) => Number(value) + 1)
        const writes = await Promise.allSettled([
          db.set('a', 1),
          db.set('bad', () => 0),
          db.set('b', 2),
        ])
        const atomic = await Promise.allSettled([
          db.setMany([
            ['a', 8],
            ['bad', () => 0],
          ]),
        ])
        return [
          count,
          writes.map((w) => w.status),
          atomic[0].status,
          await old.getMany(['visit', 'a', 'b', 'bad']),
        ]
      } finally {
        old.close()
        db.close()
      }
    }),
  ).toEqual([4, ['fulfilled', 'rejected', 'fulfilled'], 'rejected', [4, 1, 2, undefined]])
})

test('scoped localForage reads both ways, using effective names and a non-creating probe', async ({
  page,
}) => {
  expect(
    await page.evaluate(async () => {
      const { lf } = window.scoped
      const old = window.oldLF.createInstance({ name: 'notes', driver: window.oldLF.INDEXEDDB })
      old.config({ storeName: 'reading-list' })
      await old.setItem('draft', new Blob(['keep']))
      const options = { name: 'notes', storeName: old.config().storeName, existingOnly: true }
      const db = lf.createInstance(options)
      const missing = lf.createInstance({ ...options, storeName: 'missing' })
      try {
        await db.ready()
        const read = await db.getItem<Blob>('draft')
        const absent = await db.getItem('absent')
        let callback = 0
        await db.setItem('bytes', new Uint8Array([9, 4]), (err, v) => {
          if (!err) callback = v[1]
        })
        const originalBytes = await old.getItem<Uint8Array>('bytes')
        const fail = await missing.ready().then(
          () => '',
          (e) => e.name,
        )
        return [
          db.driver(),
          await read?.text(),
          absent,
          callback,
          originalBytes?.[0],
          await old.length(),
          fail,
          db.supports(lf.LOCALSTORAGE),
        ]
      } finally {
        db.close()
        missing.close()
      }
    }),
  ).toEqual(['asyncStorage', 'keep', null, 4, 9, 2, 'NotFoundError', true])
})

test('many new localForage stores that start together all reach IndexedDB, also from two pages', async ({
  page,
  context,
}) => {
  const other = await context.newPage()
  await prepare(other)
  const write = (target: Page, name: string, stores: string[]) =>
    target.evaluate(
      async ([name, stores]) => {
        const { lf } = window.scoped
        const all = stores.map((storeName) => lf.createInstance({ name, storeName }))
        await Promise.all(all.map((db) => db.setItem('key', db.config('storeName'))))
        const drivers = all.map((db) => db.driver())
        all.forEach((db) => db.close())
        return drivers
      },
      [name, stores] as const,
    )
  const read = (name: string, stores: string[]) =>
    page.evaluate(
      async ([name, stores]) => {
        const { lf } = window.scoped
        const all = stores.map((storeName) => lf.createInstance({ name, storeName }))
        const values = await Promise.all(all.map((db) => db.getItem('key')))
        all.forEach((db) => db.close())
        return { values, local: localStorage.length }
      },
      [name, stores] as const,
    )
  const names = (prefix: string, length: number) => Array.from({ length }, (_, i) => prefix + i)
  const all = names('store', 16)
  const idb = all.map(() => 'asyncStorage')
  // A first visit, an update that adds fifteen stores, and two pages with eight stores each.
  expect(await write(page, 'many-first', all)).toEqual(idb)
  await write(page, 'many-update', all.slice(0, 1))
  expect(await write(page, 'many-update', all)).toEqual(idb)
  const pages = await Promise.all([
    write(page, 'many-pages', all.slice(0, 8)),
    write(other, 'many-pages', all.slice(8)),
  ])
  expect(pages.flat()).toEqual(idb)
  // The next visit finds every record.
  await other.close()
  await page.reload()
  await prepare(page)
  for (const name of ['many-first', 'many-update', 'many-pages'])
    expect(await read(name, all)).toEqual({ values: all, local: 0 })
})

test('scoped idb-keyval preserves key identity and both directions of custom store access', async ({
  page,
}) => {
  expect(
    await page.evaluate(async () => {
      const { kv } = window.scoped,
        old = window.original
      const keys = [7, '7', new Date(500), ['a', 7], new Uint8Array([9, 7])]
      await old.setMany(keys.map((key, i) => [key, i]))
      const values = await kv.getMany([...keys, 'none', 7])
      const result = await kv.update<number>(7, (n) => Number(n) + 10)
      const custom = kv.createStore('news', 'posts')
      const original = old.createStore('news', 'posts')
      await kv.setMany(
        [
          ['x', 1],
          ['y', 2],
        ],
        original,
      )
      await old.set('z', 3, custom)
      await kv.del('x', custom)
      await kv.delMany(['y', 'missing'], original)
      const record = await old.entries(custom)
      const captured = [await kv.keys(custom), await kv.values(original), await kv.entries(custom)]
      await kv.clear(custom)
      return [
        Object.keys(kv).sort().join() === Object.keys(old).sort().join(),
        values,
        result,
        await old.get(7),
        await old.get('7'),
        record,
        captured,
        await old.keys(original),
      ]
    }),
  ).toEqual([
    true,
    [0, 1, 2, 3, 4, undefined, 0],
    undefined,
    10,
    1,
    [['z', 3]],
    [['z'], [3], [['z', 3]]],
    [],
  ])
})

test('scoped idb-keyval rolls back invalid batches, serializes updates and releases upgrades', async ({
  page,
}) => {
  expect(
    await page.evaluate(async () => {
      const { kv } = window.scoped
      const use = kv.createStore('scoped-atomic', 'numbers')
      await kv.set('n', 0, use)
      const failures = await Promise.allSettled([
        kv.setMany(
          [
            ['n', 20],
            ['bad', () => 0],
          ],
          use,
        ),
        kv.delMany(['n', NaN], use),
        kv.update(
          'n',
          () => {
            throw new Error('failed')
          },
          use,
        ),
      ])
      await Promise.all(
        Array.from({ length: 40 }, () => kv.update<number>('n', (n) => Number(n) + 1, use)),
      )
      const db = await kv.promisifyRequest(indexedDB.open('scoped-atomic', 2))
      db.close()
      return [failures.map((f) => f.status === 'rejected' && f.reason.name), await kv.get('n', use)]
    }),
  ).toEqual([['DataCloneError', 'DataError', 'Error'], 40])
})

test('localStorage and IndexedDB never exchange data silently during a migration probe', async ({
  page,
}) => {
  const out = await page.evaluate(async () => {
    const { lf } = window.scoped
    const options = { name: 'migrate-test', storeName: 'pictures', driver: lf.LOCALSTORAGE }
    const previous = window.oldLF.createInstance(options)
    const next = lf.createInstance(options)
    await previous.setItem('bytes', new Uint16Array([7, 65535]))
    const bytes = await next.getItem<Uint16Array>('bytes')
    await next.setItem('file', new Blob(['local data'], { type: 'text/plain' }))
    const previousFile = await previous.getItem<Blob>('file')
    await previous.setItem('photo', new Blob(['photo bytes'], { type: 'image/png' }))
    const read = await next.getItem<Blob>('photo')
    const probe = lf.createInstance({
      ...options,
      driver: [lf.INDEXEDDB, lf.LOCALSTORAGE],
      existingOnly: true,
    })
    const rejected = await probe.getItem('bytes').then(
      () => false,
      () => true,
    )
    const other = lf.createInstance({ ...options, driver: lf.INDEXEDDB })
    const different = await other.getItem('bytes')
    await other.setItem('private', 'db')
    const separate = await previous.getItem('private')
    other.close()
    probe.close()
    next.close()
    return [
      Array.from(bytes!),
      await previousFile?.text(),
      previousFile?.type,
      await read?.text(),
      read?.type,
      rejected,
      different,
      separate,
    ]
  })
  expect(out).toEqual([
    [7, 65535],
    'local data',
    'text/plain',
    'photo bytes',
    'image/png',
    true,
    null,
    null,
  ])
})

test('native upgrade and recovery on a closed database keep the configured schema', async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const { lf } = window.scoped
    const options = { name: 'profiles', storeName: 'cards', version: 3, driver: lf.INDEXEDDB }
    const db = lf.createInstance(options)
    await db.setItem('one', 'A')
    db._dbInfo.db.close()
    const read = await db.getItem('one')
    const second = lf.createInstance({ ...options, storeName: 'folders' })
    await second.setItem('two', 'B')
    const records = await Promise.all([db.getItem('one'), second.getItem('two')])
    const version = db._dbInfo.db.version
    db.close()
    second.close()
    const probe = lf.createInstance({ ...options, version: version + 1, existingOnly: true })
    const failed = await probe.ready().then(
      () => false,
      () => true,
    )
    const reopened = lf.createInstance({ ...options, existingOnly: true })
    await reopened.ready()
    const unchanged = reopened._dbInfo.db.version === version
    reopened.close()
    probe.close()
    return [read, records, version, failed, unchanged]
  })
  expect(result).toEqual(['A', ['A', 'B'], 4, true, true])
})

test('scoped localForage reads dense and sparse groups without fetching unrelated values', async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const { lf } = window.scoped
    const db = lf.createInstance({ name: 'ranges', driver: lf.INDEXEDDB })
    const names = Array.from({ length: 60 }, (_, i) => 'k' + i).reverse()
    const get = (keys: string[]) => Promise.all(keys.map((k) => db.getItem<{ k: string }>(k)))
    const raw = IDBObjectStore.prototype.getAll
    const probe = IDBObjectStore.prototype.getAllKeys
    let ranges = 0,
      probes = 0
    try {
      await Promise.all(names.map((k) => db.setItem(k, { k })))
      IDBObjectStore.prototype.getAll = function (...args) {
        ranges++
        return raw.apply(this, args)
      }
      IDBObjectStore.prototype.getAllKeys = function (...args) {
        probes++
        return probe.apply(this, args)
      }
      const dense = await get([...names, 'k0.5'])
      const unique = await get([...names, names[0]])
      await db.setItem('k0.5', new Uint8Array(1024 * 128))
      const pending = get(names)
      const update = db.removeItem(names[0])
      const changed = get(names)
      const sparse = await pending
      await update
      const after = await changed
      return [
        dense.length,
        dense.at(-1),
        unique[0] !== unique.at(-1),
        names.every((k, i) => dense[i]?.k === k && sparse[i]?.k === k),
        after[0],
        after[1]?.k === names[1],
        ranges,
        probes,
      ]
    } finally {
      IDBObjectStore.prototype.getAll = raw
      IDBObjectStore.prototype.getAllKeys = probe
      db.close()
    }
  })
  expect(result).toEqual([61, null, true, true, null, true, 1, 2])
})

test('compact and a real batch worker share records, recover failed files and preserve constraints', async ({
  page,
}) => {
  await prepareBatches(page)
  const results = await page.evaluate(async () => {
    const compact = window.compactApi
    const keyval = window.scoped.kv
    const stock = window.original
    const name = 'worker-files'
    const open = indexedDB.open(name)
    open.onupgradeneeded = () =>
      open.result.createObjectStore('files').createIndex('code', 'code', { unique: true })
    const db = await keyval.promisifyRequest(open)
    db.close()
    const writer = window.batchApi.createBatchWriter(
      name,
      'files',
      () => new Worker('./batch-worker.js'),
    )
    const small = compact.createStore(name, 'files')
    const ids = Array.from({ length: 48 }, (_, i) => 'file' + i)
    try {
      const first = await writer.write(ids.map((k, i) => [k, { code: i }]))
      const values = await stock.getMany(ids, small)
      const error = await writer
        .write([
          ['x', { code: 49 }],
          ['y', { code: 49 }],
        ])
        .then(
          () => '',
          (err) => err.name,
        )
      const failures = []
      for (const api of [keyval, compact]) {
        const rejected = (cause: DOMException) => cause?.name
        const single = await api.set('x', { code: 0 }, writer.store).then(() => '', rejected)
        const group = await api
          .setMany(
            [
              ['x', { code: 49 }],
              ['y', { code: 49 }],
            ],
            writer.store,
          )
          .then(() => '', rejected)
        failures.push(single, group)
      }
      const unchanged = await compact.getMany(['x', 'y'], writer.store)
      await compact.set(ids[7], { code: 77 }, writer.store)
      const partial = await writer.write(ids.map((k, i) => [k, i === 7 ? () => 0 : { code: 100 + i }]))
      const after = await stock.getMany(ids, small)
      await compact.setMany(
        [
          [4, 'number'],
          ['4', 'text'],
          [new Date(17), { a: 42 }],
        ],
        small,
      )
      const records = await keyval.getMany([4, '4', new Date(17)], writer.store)
      return [
        first.filter((r) => r.status === 'fulfilled').length,
        values.every((v, i) => v.code === i),
        error,
        failures,
        unchanged,
        partial.filter((r) => r.status === 'rejected').length,
        partial[7].status,
        after.every((v, i) => v.code === (i === 7 ? 77 : 100 + i)),
        records,
      ]
    } finally {
      writer.close()
    }
  })
  expect(results).toEqual([
    48,
    true,
    'ConstraintError',
    Array(4).fill('ConstraintError'),
    [undefined, undefined],
    1,
    'rejected',
    true,
    ['number', 'text', { a: 42 }],
  ])
})

test('a file inside a value is stored or rejected, alone and behind other writes', async ({ page }) => {
  await prepareBatches(page)
  const { native, results } = await page.evaluate(async () => {
    const { core, lf, kv } = window.scoped
    const file = () => ({ file: new Blob(['hello']) })
    // A private window of WebKit refuses files. Ask the browser without a library.
    const native = await new Promise<string>((resolve) => {
      const open = indexedDB.open('native')
      open.onupgradeneeded = () => open.result.createObjectStore('files')
      open.onsuccess = () => {
        const tx = open.result.transaction('files', 'readwrite')
        tx.objectStore('files').put(file(), 'b')
        tx.oncomplete = () => resolve('stored')
        tx.onabort = () => resolve(tx.error!.name)
      }
    })
    const single = lf.createInstance({ name: 'files', storeName: 'single' })
    const group = lf.createInstance({ name: 'files', storeName: 'group', batching: 'atomic' })
    const plain = core.createStore<Record<string, unknown>>({ name: 'files', storeName: 'plain' })
    const atomic = core.createStore<Record<string, unknown>>({
      name: 'files',
      storeName: 'atomic',
      batching: 'atomic',
    })
    const use = kv.createStore('keyval-files', 'files')
    const forage = (db: typeof single) => ({
      set: (key: string, value: unknown) => db.setItem(key, value),
      get: (key: string) => db.getItem(key),
    })
    const stores = {
      single: forage(single),
      group: forage(group),
      plain,
      atomic,
      keyval: {
        set: (key: string, value: unknown) => kv.set(key, value, use),
        get: (key: string) => kv.get(key, use),
      },
    }
    const settled = async (entries: [string, unknown][]) => {
      for (const result of await window.batchApi.setManySettled(entries, use))
        if (result.status === 'rejected') throw result.reason
    }
    const cases: [keyof typeof stores, boolean, () => Promise<unknown>][] = [
      ['single', false, () => single.setItem('b', file())],
      ['group', true, () => Promise.all([group.setItem('a', 'new'), group.setItem('b', file())])],
      ['plain', false, () => plain.set('b', file())],
      ['plain', false, () => plain.update('b', file)],
      [
        'plain',
        true,
        () =>
          plain.setMany([
            ['a', 'new'],
            ['b', file()],
          ]),
      ],
      ['atomic', true, () => Promise.all([atomic.set('a', 'new'), atomic.set('b', file())])],
      ['atomic', true, () => Promise.all([atomic.set('b', file()), atomic.set('a', 'new')])],
      ['keyval', false, () => kv.set('b', file(), use)],
      ['keyval', false, () => kv.update('b', file, use)],
      ['keyval', false, () => window.compactApi.set('b', file(), use)],
      [
        'keyval',
        true,
        () =>
          kv.setMany(
            [
              ['b', file()],
              ['a', 'new'],
            ],
            use,
          ),
      ],
      [
        'keyval',
        true,
        () =>
          settled([
            ['a', 'new'],
            ['b', file()],
          ]),
      ],
    ]
    const results = []
    for (const [name, batch, write] of cases) {
      const store = stores[name]
      await store.set('a', 'old')
      await store.set('b', 'old')
      const outcome = await write().then(
        () => 'stored',
        (error) => error.name,
      )
      const b: any = await store.get('b')
      results.push([batch, outcome, await store.get('a'), b?.file ? await b.file.text() : b])
    }
    for (const db of [single, group, plain, atomic]) db.close()
    return { native, results }
  })
  expect(results).toHaveLength(12)
  for (const [batch, ...result] of results)
    expect(result).toEqual(
      native === 'stored' ? ['stored', batch ? 'new' : 'old', 'hello'] : [native, 'old', 'old'],
    )
})

test('a value that does not fit rejects, and the rest of its batch is not stored', async ({
  playwright,
  browserName,
  baseURL,
}) => {
  test.skip(browserName === 'webkit', 'WebKit has no setting for a small quota.')
  const browser = await playwright[browserName].launch(
    browserName === 'firefox'
      ? { firefoxUserPrefs: { 'dom.quotaManager.temporaryStorage.fixedLimit': 4096 } }
      : {},
  )
  try {
    const page = await browser.newPage({ baseURL })
    if (browserName === 'chromium') {
      const session = await page.context().newCDPSession(page)
      const { origin } = new URL(baseURL!)
      await session.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 2e6 })
    }
    await prepare(page)
    await prepareBatches(page)
    const results = await page.evaluate(async () => {
      const { core, lf, kv } = window.scoped
      const big = new Uint8Array(6e6)
      for (let i = 0; i < big.length; i += 65536) crypto.getRandomValues(big.subarray(i, i + 65536))
      const entries: [string, unknown][] = [
        ['a', 'new'],
        ['b', big],
        ['c', 'new'],
      ]
      const group = lf.createInstance({ name: 'full', storeName: 'group', batching: 'atomic' })
      const store = core.createStore<Record<string, unknown>>({
        name: 'full',
        storeName: 'core',
        batching: 'atomic',
      })
      const use = kv.createStore('full-keyval', 'files')
      const writes: (() => Promise<unknown>)[] = [
        () => group.setItem('b', big),
        () => Promise.all(entries.map(([key, value]) => group.setItem(key, value))),
        () => store.set('b', big),
        () => store.setMany(entries),
        () => Promise.all(entries.map(([key, value]) => store.set(key, value))),
        () => kv.set('b', big, use),
        () => kv.setMany(entries, use),
        () => window.batchApi.setManySettled(entries, use),
      ]
      const names = []
      for (const write of writes) {
        names.push(
          await write().then(
            () => 'stored',
            (error) => error.name,
          ),
        )
        // The next writing transaction of Firefox only takes deletions.
        await Promise.all([group.removeItem('x'), store.delete('x'), kv.del('x', use)])
      }
      const left = [await group.keys(), await store.keys(), await kv.keys(use)]
      // Small values still fit.
      await Promise.all([group.setItem('a', 1), store.set('a', 1), kv.set('a', 1, use)])
      group.close()
      store.close()
      return { names, left }
    })
    expect(results).toEqual({
      names: Array(8).fill('QuotaExceededError'),
      left: [[], [], []],
    })
  } finally {
    await browser.close()
  }
})
