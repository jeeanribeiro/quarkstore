import { test, expect } from '@playwright/test'
import { build } from 'esbuild'

test.beforeEach(async ({ page }) => {
  const { outputFiles } = await build({
    stdin: { contents: 'export * from "@quarkstore/db"', resolveDir: process.cwd() },
    bundle: true,
    format: 'iife',
    globalName: 'DatabasePreview',
    write: false,
    tsconfigRaw: {},
  })
  await page.goto('./studio/vanilla.html')
  await page.addScriptTag({ content: outputFiles[0].text })
})

test('descending reads of a single index key follow primary key order on every page', async ({
  page,
}) => {
  const { expected, results } = await page.evaluate(async () => {
    const { database, table } = (
      window as Window &
        typeof globalThis & {
          DatabasePreview: typeof import('@quarkstore/db')
        }
    ).DatabasePreview
    type Row = { id: number; status: string; room: string }
    const db = database(crypto.randomUUID(), {
      version: 1,
      tables: { items: table<Row>().primaryKey('id').index('status').index(['room', 'status']) },
    })
    const rows = [4, 1, 7, 3, 6, 5, 2].map((id) => ({ id, room: 'a', status: 'open' }))
    try {
      await db.items.bulkPut([...rows, { id: 8, room: 'a', status: 'closed' }])
      const results = []
      for (const equal of [{ status: 'open' }, { room: 'a', status: 'open' }]) {
        const q = db.items.where(equal).orderBy('status', 'desc')
        const pages: Row[][] = []
        let cursor
        do {
          const part = await q.limit(3).page(cursor)
          pages.push(part.rows)
          cursor = part.cursor
        } while (cursor && pages.length <= rows.length)
        results.push({
          index: q.explain().index,
          all: await q.toArray(),
          one: await q.limit(1).toArray(),
          first: await q.first(),
          pages,
        })
      }
      return { expected: rows.sort((a, b) => b.id - a.id), results }
    } finally {
      db.close()
      indexedDB.deleteDatabase(db.name)
    }
  })
  expect(results.map((r) => r.index)).toEqual(['status', 'room+status'])
  for (const result of results) {
    expect(result.all).toEqual(expected)
    expect(result.one).toEqual(expected.slice(0, 1))
    expect(result.first).toEqual(expected[0])
    expect(result.pages).toEqual([expected.slice(0, 3), expected.slice(3, 6), expected.slice(6)])
  }
})

test('preview databases retain table names, committed revisions and per-batch markers', async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const name = 'preview-' + crypto.randomUUID()
    const fields = ['publisher', 'slowPairs', 'releasePublisher']
    // Reproduce the physical schema and commit counter of 0425ba6 without
    // requiring Git history in the published tarball or a shallow CI clone.
    const open = (create = false) =>
      new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(name, 1)
        req.onerror = () => reject(req.error)
        if (create)
          req.onupgradeneeded = () => {
            req.result.createObjectStore('$quark').put(3, 'revision')
            for (const field of fields)
              req.result.createObjectStore(field, { keyPath: 'id' }).put({ id: 1, title: field })
          }
        req.onsuccess = () => resolve(req.result)
      })
    ;(await open(true)).close()
    const { database, table } = (window as any).DatabasePreview
    const db = database(name, {
      version: 1,
      tables: Object.fromEntries(fields.map((f) => [f, table().primaryKey('id')])),
    })
    const events: number[][] = []
    let stop: undefined | (() => void)
    try {
      const values = await Promise.all(fields.map(async (f) => (await db[f].get(1)).title))
      await db.publisher.update(1, (x: unknown) => x)
      const revision = await db.metadata('revision')
      stop = db.observe((e: any) => events.push([e.revision, e.changes.length]))
      await db.slowPairs.bulkPut([
        { id: 2, title: 'second' },
        { id: 3, title: 'third' },
      ])
      await db.slowPairs.bulkDelete([1, 2])
      db.close()
      const raw = await open()
      try {
        const tx = raw.transaction(['$quark', 'slowPairs'])
        const counter = tx.objectStore('$quark').get('revision')
        const records = tx.objectStore('slowPairs').getAll()
        await new Promise<void>((resolve, reject) => {
          tx.oncomplete = () => resolve()
          tx.onabort = () => reject(tx.error)
        })
        return { values, revision, events, final: counter.result, records: records.result }
      } finally {
        raw.close()
      }
    } finally {
      stop?.()
      db.close()
      indexedDB.deleteDatabase(name)
    }
  })
  expect(result).toEqual({
    values: ['publisher', 'slowPairs', 'releasePublisher'],
    revision: 4,
    events: [
      [5, 1],
      [6, 1],
    ],
    final: 6,
    records: [{ id: 3, title: 'third' }],
  })
})

test('every operation continues on a new connection after its handle was closed elsewhere', async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const { database, table } = (
      window as Window & typeof globalThis & { DatabasePreview: typeof import('@quarkstore/db') }
    ).DatabasePreview
    const db = database(crypto.randomUUID(), {
      version: 1,
      tables: { items: table<{ id: number; title: string }>().primaryKey('id').index('title') },
    })
    const steps: Record<string, unknown> = {}
    // Closing a handle directly sends no event, just like a browser that is about to report a
    // lost connection: the next transaction is the first to find out.
    async function closed<T>(name: string, run: () => Promise<T>) {
      ;(await db.open()).close()
      steps[name] = await run().catch(String)
    }
    try {
      await closed('put', () => db.items.put({ id: 1, title: 'one' }))
      await closed('get', () => db.items.get(1))
      await closed('bulkPut', () => db.items.bulkPut([{ id: 2, title: 'two' }]))
      await closed('query', () => db.items.where({ title: 'two' }).toArray())
      await closed('transaction', () =>
        db.transaction(['items'], async (tx) => {
          const row = await tx.items.get(1)
          await tx.items.put({ id: 3, title: row!.title + ' and more' })
          return tx.items.count()
        }),
      )
      await closed('batch', () =>
        db.transaction(['items'], (tx) => {
          tx.items.delete(2)
        }),
      )
      await closed('burst', () => Promise.all([db.items.get(1), db.items.get(2), db.items.get(3)]))
      return steps
    } finally {
      db.close()
      indexedDB.deleteDatabase(db.name)
    }
  })
  expect(result).toEqual({
    put: 1,
    get: { id: 1, title: 'one' },
    bulkPut: undefined,
    query: [{ id: 2, title: 'two' }],
    transaction: 3,
    batch: undefined,
    burst: [{ id: 1, title: 'one' }, undefined, { id: 3, title: 'one and more' }],
  })
})

test('clearing the site data under an open page leaves a working, empty database', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Only Chromium can clear one origin from a test')
  await page.evaluate(async () => {
    const { database, table } = (window as any).DatabasePreview
    const db = database('cleared-' + crypto.randomUUID(), {
      version: 1,
      tables: { items: table().primaryKey('id') },
    })
    await db.items.put({ id: 1 })
    Object.assign(window, { cleared: db })
  })
  const devtools = await page.context().newCDPSession(page)
  await devtools.send('Storage.clearDataForOrigin', {
    origin: new URL(page.url()).origin,
    storageTypes: 'indexeddb',
  })
  const result = await page.evaluate(async () => {
    const { cleared: db } = window as any
    const before = await db.items.count()
    await db.items.put({ id: 2 })
    const rows = await db.items.toArray()
    db.close()
    indexedDB.deleteDatabase(db.name)
    return { before, rows }
  })
  expect(result).toEqual({ before: 0, rows: [{ id: 2 }] })
})
