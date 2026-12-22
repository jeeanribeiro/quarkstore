import { test, expect } from '@playwright/test'
import { build } from 'esbuild'
import type { Cursor } from '@quarkstore/db'

type Browser = Window & typeof globalThis & { Api: typeof import('@quarkstore/db') }
let script = ''
test.beforeEach(async ({ page }) => {
  const bundle = await build({
    stdin: { contents: 'export * from "@quarkstore/db"', resolveDir: process.cwd() },
    format: 'iife',
    globalName: 'Api',
    bundle: true,
    write: false,
    tsconfigRaw: {},
  })
  script = bundle.outputFiles[0].text
  await page.goto('./studio/vanilla.html')
  await page.addScriptTag({ content: script })
})

test('interactive writes, caught failures and a timer roll back before the next read', async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const { database, table } = (window as Browser).Api
    const db = database(crypto.randomUUID(), {
      version: 1,
      tables: {
        orders: table<{ id: number; total: number }>().primaryKey('id', { autoIncrement: true }),
        items: table<{ id: number; orderId: number }>()
          .primaryKey('id', { autoIncrement: true })
          .index('orderId'),
      },
    })
    const events: number[] = [],
      stop = db.observe((c) => events.push(c.revision))
    try {
      const id = await db.transaction(['orders', 'items'], async (tx) => {
        const orderId = await tx.orders.add({ total: 10 })
        await tx.items.add({ orderId })
        await tx.orders.update(orderId, { total: 11 })
        return (await tx.items.where({ orderId }).first())!.orderId
      })
      const errors: string[] = []
      for (const kind of ['duplicate', 'timer', 'throw']) {
        try {
          await db.transaction(['orders', 'items'], async (tx) => {
            await tx.orders.add({ total: 20 })
            if (kind === 'duplicate') {
              try {
                await tx.items.add({ id: 1, orderId: id })
              } catch {}
            } else if (kind === 'timer') await new Promise((resolve) => setTimeout(resolve, 200))
            else throw Error('callback failed')
          })
        } catch (e) {
          errors.push(String(e))
        }
      }
      const data = await db.transaction(
        ['orders', 'items'],
        async (tx) => [await tx.orders.toArray(), await tx.items.count()],
        { mode: 'readonly' },
      )
      return { id, events, data, errors }
    } finally {
      stop()
      db.close()
      indexedDB.deleteDatabase(db.name)
    }
  })
  expect(result.id).toBe(1)
  expect(result.events).toEqual([1])
  expect(result.data).toEqual([[{ id: 1, total: 11 }], 1])
  expect(result.errors).toEqual([
    expect.stringMatching(/ConstraintError/),
    expect.stringMatching(/await tx/),
    expect.stringMatching(/callback failed/),
  ])
})

for (const source of ['timer', 'message', 'digest', 'fetch'] as const) {
  test(`transactions stay atomic and consistent across a ${source} wait`, async ({ page }) => {
    test.setTimeout(120_000)
    const result = await page.evaluate(async (source) => {
      const { database, table } = (window as Browser).Api
      const db = database(crypto.randomUUID(), {
        version: 1,
        tables: { t: table<{ id: number }>().primaryKey('id') },
      })
      const channel = new MessageChannel()
      const waits = {
        timer: () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
        message: () =>
          new Promise<void>((resolve) => {
            channel.port1.onmessage = () => resolve()
            channel.port2.postMessage(1)
          }),
        digest: () => crypto.subtle.digest('SHA-256', new Uint8Array([1])),
        // Require a new network request even when the document is already in the page cache.
        fetch: () =>
          fetch('?' + crypto.randomUUID(), { cache: 'no-store' }).then((response) => response.text()),
      }
      let commits = 0,
        expectedCommits = 0,
        nextId = 1
      const stop = db.observe(() => commits++)
      try {
        const connection = await db.open()
        const begin = connection.transaction.bind(connection)
        let store: IDBObjectStore | undefined
        connection.transaction = (...args) => {
          const native = begin(...args)
          if (native.objectStoreNames.contains('t')) store = native.objectStore('t')
          return native
        }
        // Probe the transaction at the exact continuation, without adding a request.
        // IndexedDB checks activity before validating the deliberately invalid key.
        function activity() {
          // A digest may already be fulfilled before db.run creates a transaction.
          if (!store) return 'opening'
          try {
            store.getKey(NaN)
          } catch (e) {
            if (e instanceof DOMException && e.name === 'TransactionInactiveError') return 'inactive'
            if (e instanceof DOMException && e.name === 'DataError') return 'active'
            throw e
          }
          throw Error('IndexedDB accepted NaN as a key')
        }
        const inactive: Record<string, number> = {}
        for (const phase of ['after write', 'in flight', 'before write', 'return', 'readonly']) {
          inactive[phase] = 0
          for (let i = 0; i < 60; i++) {
            const first = nextId++,
              second = nextId++
            let pending: Promise<unknown> | undefined
            const other = () => (pending = waits[source]())
            store = undefined
            let resumed: ReturnType<typeof activity> | undefined,
              success = false,
              value: unknown
            try {
              if (phase === 'readonly') {
                value = await db.transaction(
                  ['t'],
                  async (tx) => {
                    const row = await tx.t.get(first)
                    await other()
                    resumed = activity()
                    return row?.id ?? 0
                  },
                  { mode: 'readonly' },
                )
              } else {
                value = await db.transaction(['t'], async (tx) => {
                  if (phase === 'in flight') tx.t.put({ id: first })
                  else if (phase !== 'before write') await tx.t.put({ id: first })
                  await other()
                  resumed = activity()
                  if (phase !== 'return') await tx.t.put({ id: second })
                  return 1
                })
              }
              success = true
            } catch (e) {
              if (!/idle.*await tx/.test(String(e))) throw e
            }
            // An idle abort can win the race. Let the foreign task finish too.
            await pending
            const label = `${source}, ${phase}, attempt ${i}`
            if (!pending) throw Error(`${label}: wait never started`)
            if (!resumed || (resumed === 'opening' && source !== 'digest'))
              throw Error(`${label}: missing native transaction`)
            if (resumed === 'inactive') inactive[phase]++
            // A built-in promise can resume while IndexedDB still accepts requests.
            if (success && (resumed === 'inactive' || source === 'timer' || source === 'message'))
              throw Error(`${label}: unexpected commit (${resumed})`)
            const wrote = success && phase !== 'readonly'
            if (success && value !== (wrote ? 1 : 0)) throw Error(`${label}: wrong callback result`)
            const [a, b] = await db.t.getMany([first, second])
            if (!!a !== (wrote && phase !== 'before write') || !!b !== (wrote && phase !== 'return'))
              throw Error(`${label}: unexpected stored rows`)
            if (wrote) expectedCommits++
          }
        }
        return { expectedCommits, commits, inactive, revision: (await db.metadata('revision')) ?? 0 }
      } finally {
        channel.port1.close()
        channel.port2.close()
        stop()
        db.close()
        indexedDB.deleteDatabase(db.name)
      }
    }, source)
    if (source === 'fetch') {
      for (const [phase, count] of Object.entries(result.inactive))
        expect(count, `no inactive fetch during ${phase}`).toBeGreaterThan(0)
      if (result.expectedCommits) console.log('Fetch resumed in an active transaction', result)
    }
    expect(result.commits).toBe(result.expectedCommits)
    expect(result.revision).toBe(result.expectedCommits)
  })
}

test('a foreign request cannot resume a transaction with a write still in flight', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { database, table } = (window as Browser).Api
    const db = database(crypto.randomUUID(), {
      version: 1,
      tables: { t: table<{ id: number }>().primaryKey('id') },
    })
    let commits = 0
    const stop = db.observe(() => commits++)
    try {
      // Hold the store until this request returns. The tested transaction has started,
      // but none of its own requests can deliver an event in the meantime.
      const connection = await db.open()
      const blocker = connection.transaction('t', 'readwrite').objectStore('t').getKey(0)
      let resumed = false
      const error = await db
        .transaction(['t'], async (tx) => {
          tx.t.put({ id: 1 })
          await new Promise<void>((resolve) => {
            blocker.onsuccess = () => resolve()
          })
          resumed = true
          await tx.t.put({ id: 2 })
        })
        .then(() => 'committed', String)
      return {
        error,
        resumed,
        commits,
        count: await db.t.count(),
        revision: await db.metadata('revision'),
      }
    } finally {
      stop()
      db.close()
      indexedDB.deleteDatabase(db.name)
    }
  })
  expect(result).toEqual({
    error: expect.stringMatching(/idle.*await tx/),
    resumed: true,
    commits: 0,
    count: 0,
    revision: undefined,
  })
})

// A page that delivers one result per frame is checked before its requests are chained. The
// check never goes ahead of a callback's requests. Its results would be events of the transaction,
// and WebKit can resume a wait on something else inside one of them.
test('a pending check follows a transaction callback and never holds its requests', async ({
  page,
}) => {
  const cases = ['in flight', 'before write', 'unawaited'].flatMap((phase) =>
    ['timer', 'message'].map((source) => [phase, source]),
  )
  for (const [phase, source] of [...cases, ['settles', '']]) {
    // The answer belongs to the document. Each case needs a page that has none yet.
    await page.goto('./studio/vanilla.html')
    await page.addScriptTag({ content: script })
    const result = await page.evaluate(
      async ([phase, source]) => {
        const { database, table } = (window as Browser).Api
        const db = database(crypto.randomUUID(), {
          version: 1,
          tables: { t: table<{ id: number }>().primaryKey('id') },
        })
        // Deliver read results a frame apart in every engine, as WebKit does on Windows, and
        // list the requests to this database in the order in which they are issued. The page
        // has a database of its own.
        const proto = IDBObjectStore.prototype
        const requests: string[] = []
        for (const name of ['get', 'getKey', 'put'] as const) {
          const native = proto[name] as (...args: unknown[]) => IDBRequest
          proto[name] = function (this: IDBObjectStore, ...args: unknown[]) {
            const request = native.apply(this, args)
            if (this.transaction.db.name === db.name)
              requests.push(this.name === 't' ? name : name + '*')
            if (name !== 'put')
              request.addEventListener('success', () => {
                const end = performance.now() + 9
                while (performance.now() < end);
              })
            return request
          } as never
        }
        const channel = new MessageChannel()
        const waits = {
          timer: () => new Promise<void>((resolve) => setTimeout(resolve, 0)),
          message: () =>
            new Promise<void>((resolve) => {
              channel.port1.onmessage = () => resolve()
              channel.port2.postMessage(1)
            }),
        }
        const modes: string[] = []
        db.diagnostics.add((e) => e.type === 'schedule' && modes.push(e.detail))
        let commits = 0
        const stop = db.observe(() => commits++)
        try {
          await db.open()
          // Two gaps of a frame make the next operation check the page.
          await db.t.getMany([1, 2])
          await db.t.getMany([3, 4])
          requests.length = 0
          let pending: Promise<unknown> | undefined,
            error = ''
          try {
            await db.transaction(['t'], async (tx) => {
              if (phase !== 'before write') tx.t.put({ id: 1 })
              if (phase === 'settles') return void (await tx.t.put({ id: 2 }))
              await (pending = waits[source as keyof typeof waits]())
              if (phase !== 'unawaited') await tx.t.put({ id: 2 })
            })
          } catch (e) {
            error = String(e)
          }
          await pending
          const sent = requests.join(' ')
          const before = modes.join()
          // A transaction that ended early left the check to this write.
          requests.length = 0
          await db.t.put({ id: 9 })
          const next = requests.filter((name) => name === 'getKey*').length
          const rows = (await db.t.getMany([1, 2, 9])).map(Boolean)
          const revision = await db.metadata('revision')
          return { error, sent, before, modes: modes.join(), next, commits, rows, revision }
        } finally {
          channel.port1.close()
          channel.port2.close()
          stop()
          db.close()
          indexedDB.deleteDatabase(db.name)
        }
      },
      [phase, source],
    )
    const settled = phase === 'settles'
    expect(result, `${phase} ${source}`).toEqual({
      error: settled ? '' : expect.stringMatching(/idle.*await tx/),
      // The callback's requests go out first, chained while the page has not answered. One
      // request for a key asks whether a waiting callback is still there. The four requests
      // of the check come only after a callback that settled, ahead of the revision.
      sent: expect.stringMatching(
        settled
          ? /^put put( getKey\*){4,6} get\* put\*$/
          : phase === 'before write'
            ? /^getKey\*$/
            : /^put( getKey\*)?$/,
      ),
      before: '',
      modes: 'serial',
      next: settled ? 0 : 4,
      commits: settled ? 2 : 1,
      rows: [settled, settled, true],
      revision: settled ? 2 : 1,
    })
  }
})

test('microtasks, parallel requests, helper functions and queued bursts commit together', async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const { database, table } = (window as Browser).Api
    const db = database(crypto.randomUUID(), {
      version: 1,
      tables: { t: table<{ id: number; n: number }>().primaryKey('id') },
    })
    const ready = Promise.resolve(5)
    try {
      await db.open()
      for (let n = 1; n <= 60; n++) {
        const lastId = n === 60 ? 102 : 7
        const value = await db.transaction(['t'], async (tx) => {
          const helper = async (scope: typeof tx) => {
            await scope.t.put({ id: 1, n })
            await scope.t.update(1, { n: n + 1 })
            return await scope.t.get(1)
          }
          const row = await helper(tx)
          for (let i = 0; i < 25; i++) await null
          const [key, read, constant] = await Promise.all([
            tx.t.put({ id: 2, n }),
            tx.t.get(1),
            Promise.resolve(5),
          ])
          if (row?.n !== n + 1 || key !== 2 || read?.n !== row.n || constant !== (await ready))
            throw Error('Unexpected helper or parallel result')
          const second = await tx.t.get(2)
          for (let id = 3; id <= lastId; id++) tx.t.put({ id, n })
          return second?.n
        })
        if (value !== n || (await db.t.get(lastId))?.n !== n) throw Error('Missing queued write')
      }
      return { rows: await db.t.count(), revision: await db.metadata('revision') }
    } finally {
      db.close()
      indexedDB.deleteDatabase(db.name)
    }
  })
  expect(result).toEqual({ rows: 102, revision: 60 })
})

test('distinct multi-entry rows and compound anyOf pages use a stable primary tiebreaker', async ({
  page,
}) => {
  const results = await page.evaluate(async () => {
    const { database, table } = (window as Browser).Api
    type Row = { id: number; group: string; score: number; tags: string[] }
    const db = database(crypto.randomUUID(), {
      version: 1,
      tables: {
        items: table<Row>().primaryKey('id').index(['group', 'score']).index('tags', { multi: true }),
      },
    })
    const rows = Array.from({ length: 23 }, (_, id) => ({
      id,
      group: id % 2 ? 'a' : 'b',
      score: id % 4,
      tags: id % 3 ? ['a', 'b', 'b'] : ['b'],
    }))
    try {
      await db.items.bulkPut(rows)
      const results = []
      for (const direction of ['asc', 'desc'] as const) {
        for (const q of [
          db.items.anyOf('group', ['b', 'a', 'b']).orderBy('score', direction),
          db.items.anyOf('tags', ['b', 'a']).orderBy('id', direction),
        ]) {
          const expected = [...rows].sort(
            (a, b) =>
              ((q.settings.order === 'score' ? a.score - b.score : 0) || a.id - b.id) *
              (direction === 'desc' ? -1 : 1),
          )
          const pages: Row[] = []
          let cursor: Cursor | undefined
          do {
            const part = await q.limit(3).page(cursor)
            pages.push(...part.rows)
            cursor = part.cursor
          } while (cursor && pages.length <= rows.length)
          results.push({ pages, expected, first: await q.first(), count: await q.count() })
        }
      }
      return { results, members: await db.items.where({ tags: 'a' }).count() }
    } finally {
      db.close()
      indexedDB.deleteDatabase(db.name)
    }
  })
  expect(results.members).toBe(15)
  for (const { pages, expected, first, count } of results.results) {
    expect(pages).toEqual(expected)
    expect(first).toEqual(expected[0])
    expect(count).toBe(expected.length)
  }
})
