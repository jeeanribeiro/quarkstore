import { test, expect } from '@playwright/test'
import { build } from 'esbuild'
import type { Table } from 'dexie'

type Message = { id: string; rank: number; body: string }
declare global {
  interface Window {
    stores: {
      prior: typeof import('idb')
      next: typeof import('idb')
      stock: typeof import('dexie')
      modern: typeof import('dexie')
    }
  }
}
let code: string
test.beforeAll(async () => {
  code = (
    await build({
      stdin: {
        contents: `
    import * as prior from 'idb'
    import * as next from '@quarkstore/idb'
    import * as stock from 'dexie'
    import * as modern from '@quarkstore/dexie'
    window.stores={prior,next,stock,modern}`,
        resolveDir: process.cwd(),
      },
      format: 'iife',
      bundle: true,
      minify: true,
      write: false,
      target: 'es2020',
    })
  ).outputFiles[0].text
})
test.beforeEach(async ({ page }) => {
  await page.route('**/advanced.html', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Storage</title>' }),
  )
  await page.goto('./advanced.html')
  await page.addScriptTag({ content: code })
})

test('idb opens a real schema, preserves requests and rejects an aborted multi-store transaction', async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const { prior, next } = window.stores
    const name = 'inbox'
    const older = await prior.openDB(name, 1, {
      upgrade(db) {
        db.createObjectStore('a').createIndex('rank', 'rank')
        db.createObjectStore('b')
      },
    })
    await older.put('a', { rank: 5 }, ['m', 1])
    const db = await next.openDB(name)
    const tx = db.transaction(['a', 'b'], 'readwrite')
    const put = tx.objectStore('b').put(52, 'abort')
    const request = next.unwrap(put)
    const native = next.unwrap(db)
    const stable = next.wrap(native) === db && tx.objectStore('b') === tx.objectStore('b')
    await put
    tx.abort()
    const abort = await tx.done.then(
      () => '',
      (e) => e.name,
    )
    const missing = await older.get('b', 'abort')
    const old = await db.getFromIndex('a', 'rank', 5)
    await db.add('a', { rank: 7 }, 2)
    const duplicate = await db.add('a', { rank: 9 }, 2).then(
      () => '',
      (e) => e.name,
    )
    const latest = await older.get('a', 2)
    const read = db.transaction('a')
    const all = []
    for await (const cursor of read.store.index('rank')) all.push(cursor.value.rank)
    await read.done
    older.close()
    db.close()
    await next.deleteDB(name)
    return [
      stable,
      request instanceof IDBRequest,
      abort,
      missing,
      old.rank,
      duplicate,
      latest.rank,
      all,
    ]
  })
  expect(result).toEqual([true, true, 'AbortError', undefined, 5, 'ConstraintError', 7, [5, 7]])
})

test('Dexie migrates the same database in both directions and aborts invalid changes', async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const { stock, modern } = window.stores
    if (stock.Dexie === modern.Dexie) throw Error('Independent implementations required')
    const name = 'upgrade'
    const original = new stock.Dexie(name)
    original.version(1).stores({ pages: 'id,title' })
    await original.table('pages').add({ id: 1, title: 'first' })
    original.close()
    const db = new modern.Dexie(name)
    db.version(1).stores({ pages: 'id,title' })
    db.version(2)
      .stores({ pages: 'id,&title,rank' })
      .upgrade((tx) => tx.table('pages').toCollection().modify({ rank: 1 }))
    await db.open()
    const table = db.table('pages')
    await db.transaction('rw', table, async () => {
      await table.add({ id: 2, title: 'second', rank: 2 })
      await db.transaction('rw', table, async () => {
        await table.update(1, { rank: 5 })
      })
    })
    const failure = await db
      .transaction('rw', table, async () => {
        await table.update(1, { rank: 10 })
        await table.add({ id: 3, title: 'second' })
      })
      .then(
        () => '',
        (e) => e.name,
      )
    const partial = await table
      .bulkPut([
        { id: 4, title: 'second' },
        { id: 5, title: 'fifth', rank: 20 },
      ])
      .then(
        () => '',
        (e) => e.name,
      )
    db.close()
    const back = new stock.Dexie(name)
    await back.open()
    const rows = await back.table('pages').orderBy('rank').toArray()
    await back.delete()
    return [failure, partial, rows.map((r) => [r.id, r.rank])]
  })
  expect(result).toEqual([
    'ConstraintError',
    'BulkError',
    [
      [2, 2],
      [1, 5],
      [5, 20],
    ],
  ])
})

test('Dexie anyOf handles dense, sparse, missing, duplicate and filtered keys and respects hooks', async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const { stock, modern } = window.stores
    const name = 'selection'
    const db = new modern.Dexie(name)
    db.version(1).stores({ messages: 'id,rank' })
    const table: Table<Message, string> = db.table('messages')
    const keys = Array.from({ length: 32 }, (_, i) => String(i).padStart(3, '0'))
    await table.bulkPut(keys.map((id, i) => ({ id, rank: i % 3, body: id })))
    const all = [...keys].reverse().concat(keys[0])
    const sparse = keys.filter((_, i) => i % 2 === 0).concat('999')
    const native = IDBObjectStore.prototype.getAll
    let reads = 0
    IDBObjectStore.prototype.getAll = function (...args) {
      reads++
      return native.apply(this, args)
    }
    const dense = await table.where('id').anyOf(all).toArray()
    const bulk = reads
    const points = await table.where('id').anyOf(sparse).toArray()
    const after = reads
    IDBObjectStore.prototype.getAll = native
    const reference = new stock.Dexie(name)
    await reference.open()
    const other: Table<Message, string> = reference.table('messages')
    const originalDense = await other.where('id').anyOf(all).toArray()
    const originalSparse = await other.where('id').anyOf(sparse).toArray()
    async function selected(t: Table<Message, string>) {
      const [reverse, filtered, indexed, union] = await Promise.all([
        t.where(':id').anyOf(all).reverse().toArray(),
        t
          .where('id')
          .anyOf(all)
          .filter((r) => r.rank === 1)
          .offset(2)
          .limit(3)
          .toArray(),
        t.where('rank').anyOf(0, 2).toArray(),
        t.where('id').anyOf(sparse).or('rank').equals(1).toArray(),
      ])
      // Dexie merges or() cursors in parallel across indexes. Only this result
      // has undefined order. Keep duplicate rows and compare every field.
      union.sort((a, b) => indexedDB.cmp(a.id, b.id))
      return { reverse, filtered, indexed, union }
    }
    const preview = await selected(table)
    const original = await selected(other)
    const expectedUnion = keys
      .map((id, i) => ({ id, rank: i % 3, body: id }))
      .filter((row, i) => i % 2 === 0 || row.rank === 1)
    let count = 0
    table.hook('reading', (row) => {
      count++
      return { ...row, body: 'mapped' }
    })
    const mapped = await table.where('id').anyOf(all).toArray()
    reference.close()
    await db.delete()
    return {
      reads: [bulk, after],
      dense,
      points,
      originalDense,
      originalSparse,
      preview,
      original,
      expectedUnion,
      count,
      mapped,
    }
  })
  expect(result.reads).toEqual([1, 1])
  expect(result.dense).toHaveLength(32)
  expect(result.points).toHaveLength(16)
  expect(result.dense).toEqual(result.originalDense)
  expect(result.points).toEqual(result.originalSparse)
  expect(result.preview.union).toEqual(result.expectedUnion)
  expect(result.preview).toEqual(result.original)
  expect(result.count).toBe(32)
  expect(result.mapped).toEqual(result.dense.map((row) => ({ ...row, body: 'mapped' })))
})

test('Dexie liveQuery publishes committed changes and skips rolled-back data', async ({ page }) => {
  const values = await page.evaluate(async () => {
    const { modern } = window.stores
    const db = new modern.Dexie('reactive')
    db.version(1).stores({ messages: 'id' })
    const table = db.table('messages')
    const keys = Array.from({ length: 14 }, (_, i) => String(i).padStart(2, '0'))
    await table.bulkPut(keys.map((id) => ({ id, rank: 0 })))
    const seen: number[] = []
    await new Promise<void>((resolve, reject) => {
      const sub = modern
        .liveQuery(() => table.where('id').anyOf(keys).toArray())
        .subscribe({
          next(rows) {
            const rank = rows[0].rank
            seen.push(rank)
            if (seen.length === 1) {
              db.transaction('rw', table, async () => {
                await table.update('00', { rank: 1 })
                throw Error('abort')
              })
                .catch(() => table.update('00', { rank: 2 }))
                .catch(reject)
            }
            if (rank === 2) {
              sub.unsubscribe()
              resolve()
            }
          },
          error: reject,
        })
    })
    await db.delete()
    return seen
  })
  expect([...new Set(values)]).toEqual([0, 2])
})

test('an old liveQuery run cannot replace the value from a newer subscription', async ({ page }) => {
  const result = await page.evaluate(async () => {
    async function race(provider: typeof window.stores.modern) {
      const published: number[] = []
      let started!: () => void
      let release!: (v: number) => void
      const pending = new Promise<number>((resolve) => {
        release = resolve
      })
      const running = new Promise<void>((resolve) => {
        started = resolve
      })
      let round = 0
      const query = provider.liveQuery(() => {
        if (++round === 1) {
          started()
          return pending
        }
        return Promise.resolve(2)
      })
      const first = query.subscribe((value) => published.push(value))
      await running
      first.unsubscribe()
      let current!: () => void
      const ready = new Promise<void>((resolve) => {
        current = resolve
      })
      const second = query.subscribe((value) => {
        published.push(value)
        current()
      })
      await ready
      release(1)
      await new Promise((resolve) => setTimeout(resolve, 0))
      second.unsubscribe()
      return { published, cached: query.getValue?.(), has: query.hasValue?.() }
    }
    return { stock: await race(window.stores.stock), preview: await race(window.stores.modern) }
  })
  // An observable in the pinned stock version can have a stale synchronous
  // value even though its observer receives only the newer result.
  expect(result.stock.published).toEqual([2])
  expect(result.preview).toEqual({ published: [2], cached: 2, has: true })
  await test
    .info()
    .attach('live-query-race', { contentType: 'application/json', body: JSON.stringify(result) })
})

test('a sparse primary key seek respects middleware and the transaction snapshot', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { Dexie } = window.stores.modern
    const db = new Dexie('qs-middleware')
    db.version(1).stores({ items: 'id,rank' })
    const t = db.table('items')
    const ids = Array.from({ length: 129 }, (_, i) => i)
    await t.bulkPut(ids.map((id) => ({ id, rank: id % 2 })))
    const wanted = ids.filter((i) => i % 4 === 0)
    const list = () =>
      t
        .where('id')
        .anyOf([...wanted, 0, 99.5, 156])
        .toArray()
        .then((rows) => rows.map((row) => row.id))
    const first = await list()
    let opened = 0
    db.use({
      stack: 'dbcore',
      name: 'ReadCounter',
      create(core) {
        return {
          ...core,
          table(name) {
            const table = core.table(name)
            return {
              ...table,
              openCursor(req) {
                opened++
                return table.openCursor(req)
              },
            }
          },
        }
      },
    })
    db.close()
    await db.open()
    const second = await list()
    const calls = opened
    await db
      .transaction('rw', t, async () => {
        await t.delete(4)
        const read = await list()
        if (read.includes(4)) throw Error('Missing transactional update')
        throw Error('rollback')
      })
      .catch((e) => {
        if (e.message !== 'rollback') throw e
      })
    const final = await list()
    await db.delete()
    return { first, second, final, wanted, calls }
  })
  expect(result.first).toEqual(result.wanted)
  expect(result.second).toEqual(result.wanted)
  expect(result.final).toEqual(result.wanted)
  expect(result.calls).toBeGreaterThan(0)
})

test('idb preserves raw event handlers and isolates aborted requests after reopen', async ({
  page,
}) => {
  const data = await page.evaluate(async () => {
    const { prior, next } = window.stores
    const db = await next.openDB('events', 1, {
      upgrade(d) {
        d.createObjectStore('rows').createIndex('value', 'value')
      },
    })
    const calls: string[] = []
    const write = db.transaction('rows', 'readwrite')
    const saved = write.store.put({ value: 1 }, 'first')
    const again = next.wrap(next.unwrap(saved))
    next.unwrap(saved).onsuccess = () => calls.push('put')
    next.unwrap(write).oncomplete = () => calls.push('complete')
    const results = await Promise.all([saved, again, write.done])
    const tx = db.transaction('rows', 'readwrite')
    await tx.store.put('abort', 't')
    next.unwrap(tx).onabort = () => calls.push('abort')
    tx.abort()
    const aborted = await tx.done.catch((e) => e.name)
    await db.put('rows', { value: 2 }, 'next')
    db.close()
    const old = await prior.openDB('events')
    const keys = await old.getAllKeys('rows')
    const iterated = []
    for await (const cursor of old.transaction('rows').store) iterated.push(cursor.key)
    old.close()
    await next.deleteDB('events')
    return { calls, results, keys, iterated, aborted }
  })
  expect(data).toEqual({
    calls: ['put', 'complete', 'abort'],
    results: ['first', 'first', undefined],
    keys: ['first', 'next'],
    iterated: ['first', 'next'],
    aborted: 'AbortError',
  })
})

test('single-key Dexie updates preserve hooks, counts, unique errors and rollback', async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const { stock, modern } = window.stores
    async function inspect(provider: typeof modern, name: string) {
      const db = new provider.Dexie(name)
      db.version(1).stores({ rows: 'id,&name', _qsPlain: 'id', external: '' })
      const t = db.table('rows')
      await t.bulkPut([
        { id: 0, name: 'a', meta: { hits: 0 } },
        { id: 1, name: 'b' },
      ])
      const seen: unknown[] = []
      t.hook('updating', (changes, key, old) => {
        seen.push([key, changes, old])
      })
      const original = IDBObjectStore.prototype.getAllKeys
      let scans = 0
      IDBObjectStore.prototype.getAllKeys = function (...args) {
        scans++
        return original.apply(this, args)
      }
      const counts = []
      try {
        counts.push(await t.update(0, { 'meta.hits': 1 }))
        counts.push(await t.update(123, { name: 'missing' }))
      } finally {
        IDBObjectStore.prototype.getAllKeys = original
      }
      counts.push(await t.update(0, { 'meta.hits': 1 }))
      counts.push(
        await t
          .where(':id')
          .equals(0)
          .filter(() => false)
          .modify({ name: 'skipped' }),
      )
      counts.push(await t.update(0, { name: 'b' }).catch((e) => [e.name, e.failures[0].name]))
      // Dexie adds the new key before deleting the old one. The original
      // unique index still owns 'b' until that operation succeeds.
      counts.push(await t.update(1, { id: 5 }).catch((e) => [e.name, e.failures[0].name]))
      counts.push(await t.update(1, { id: 5, name: 'c' }))
      const aborted = await db
        .transaction('rw', t, async () => {
          await t.add({ id: 2, name: 'abort' })
          await t.update(2, { name: 'rollback' })
          throw Error('stop')
        })
        .catch((e) => e.message)
      const rows = await t.toArray()
      const extra = db.table('_qsPlain')
      await extra.put({ id: 'a' })
      counts.push(await extra.update('a', { ok: 1 }))
      const ext = db.table('external')
      await ext.put({ count: 1 }, 'x')
      counts.push(await ext.update('x', { count: 2 }))
      const external = await ext.toArray()
      await db.delete()
      return { scans, data: { counts, rows, aborted, seen, external } }
    }
    return [await inspect(stock, 'old'), await inspect(modern, 'new')]
  })
  expect(result[1].data).toEqual(result[0].data)
  expect(result[1].data.counts).toEqual([
    1,
    0,
    1,
    0,
    ['Error', 'ConstraintError'],
    ['Error', 'ConstraintError'],
    1,
    1,
    1,
  ])
  expect(result[0].scans).toBe(2)
  expect(result[1].scans).toBe(0)
})

test('single-key updates keep custom Dexie middleware on the original path', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const db = new window.stores.modern.Dexie('observe-keys')
    const reads: string[] = []
    db.use({
      stack: 'dbcore',
      name: 'Trace',
      create(core) {
        return {
          ...core,
          table(name) {
            const t = core.table(name)
            return {
              ...t,
              query(req) {
                reads.push(req.values ? 'query' : 'keys')
                return t.query(req)
              },
              getMany(req) {
                reads.push('getMany')
                return t.getMany(req)
              },
            }
          },
        }
      },
    })
    db.version(1).stores({ rows: 'id' })
    const t = db.table('rows')
    await t.add({ id: 'one' })
    reads.length = 0
    const count = await t.update('one', { value: 2 })
    const row = await t.get('one')
    await db.delete()
    return { reads, count, row }
  })
  expect(result).toEqual({ reads: ['keys', 'getMany'], count: 1, row: { id: 'one', value: 2 } })
})

for (const mode of ['native', 'no weak references', 'delayed cleanup'] as const) {
  test('Dexie limits the connection list after lowering the cap with ' + mode, async ({ page }) => {
    if (mode !== 'native') {
      // Reload before modifying globals so Dexie's singleton starts in a fresh realm.
      await page.reload()
      // Simulate missing GC features and two references awaiting finalization.
      // The suite loads the actual package again after changing the test environment.
      await page.evaluate((mode) => {
        let added = 0
        class TestRef {
          stale = ++added <= 2
          constructor(private value: unknown) {}
          deref() {
            return this.stale ? undefined : this.value
          }
        }
        Object.defineProperty(globalThis, 'WeakRef', {
          value: mode === 'no weak references' ? undefined : TestRef,
          configurable: true,
        })
      }, mode)
      await page.addScriptTag({ content: code })
    }
    const seen = await page.evaluate(async () => {
      const Dexie = window.stores.modern.Dexie as typeof window.stores.modern.Dexie & {
        connections: InstanceType<typeof window.stores.modern.Dexie>[]
      }
      const handles: InstanceType<typeof Dexie>[] = []
      const observations = []
      try {
        for (const maxConnections of [10, 10, 10, 10, 10, 3, 3, 1]) {
          const db = new Dexie('cap', { maxConnections })
          db.version(1).stores({ records: 'id' })
          await db.open()
          handles.push(db)
          if (maxConnections <= 3)
            observations.push(Dexie.connections.map((item) => handles.indexOf(item)))
        }
        // Eviction is bookkeeping only. Closing an evicted handle must never remove the newest one.
        await handles[0].table('records').put({ id: 1 })
        handles[0].close()
        observations.push(Dexie.connections.map((item) => handles.indexOf(item)))
      } finally {
        for (const db of handles) db.close()
        await Dexie.delete('cap')
      }
      return { observations, remaining: Dexie.connections.length }
    })
    expect(seen).toEqual({ observations: [[3, 4, 5], [4, 5, 6], [7], [7]], remaining: 0 })
  })
}
