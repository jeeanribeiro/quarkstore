import { AsyncLocalStorage } from 'node:async_hooks'
import { afterEach, expect, test, vi } from 'vitest'
import { database, table, type Transaction } from '../packages/db/src/index'
import { live } from '../packages/reactive/src/index'
import { createSync, type Operation, type Remote } from '../packages/sync/src/index'
import { createSyncServer } from '../packages/sync/src/server'

type Task = { id: string; title?: string; slug?: string; extra?: unknown; tags?: string[] }
const tasks = table<Task>()
  .primaryKey('id')
  .index('slug', { unique: true })
  .index('tags', { multi: true })
const clean: (() => unknown)[] = []
afterEach(async () => {
  for (const close of clean.splice(0).reverse()) await close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
const options = {
  endpoint: 'http://local',
  workspace: 'demo',
  tables: ['tasks'] as const,
  automatic: false,
  token: () => 'alice',
}
function open(name: string = crypto.randomUUID()) {
  const db = database(name, { version: 1, tables: { tasks, notes: tasks } })
  clean.push(() => db.close())
  return db
}
type DB = ReturnType<typeof open>
type Config = Parameters<typeof createSync<DB>>[1]
function client(db: DB, changes: Partial<Config>) {
  const sync = createSync(db, { ...options, ...changes })
  clean.push(() => sync.dispose())
  return sync
}
async function serve() {
  const server = createSyncServer({
    file: ':memory:',
    authorize: (id) => ({ id, role: id === 'guest' ? 'reader' : 'owner' }),
  })
  clean.push(() => server.close())
  return server.listen()
}
const action = (url: Parameters<typeof fetch>[0]) => new URL(String(url)).searchParams.get('action')
const body = (init?: RequestInit) => JSON.parse(String(init?.body))
const row = (title: string, id = 'a') => ({ id, title })
const lost =
  (times: number, pushes: Operation[][] = []): typeof fetch =>
  async (url, init) => {
    const response = await fetch(url, init)
    if (action(url) === 'push') {
      pushes.push(body(init).operations)
      if (times-- > 0) throw Error('lost answer')
    }
    return response
  }

test('steady sync writes check the binding and the conflicts once and queue each row', async () => {
  const db = open()
  const sync = client(db, { userId: 'alice' })
  await db.tasks.put(row('initial'))
  const handle = await db.open()
  const transaction = handle.transaction.bind(handle)
  let requests = 0
  vi.spyOn(handle, 'transaction').mockImplementation((...args) => {
    const tx = transaction(...args)
    if (tx.mode === 'readwrite')
      tx.addEventListener(
        'success',
        (event) => {
          if ((event.target as IDBRequest).source === tx.objectStore('$quark')) requests++
        },
        true,
      )
    return tx
  })
  // The database itself reads and writes the revision once per commit.
  await db.tasks.put(row('put'))
  expect.soft(requests).toBe(5)
  requests = 0
  await db.tasks.update('a', (r) => ({ ...r, title: 'update' }))
  expect.soft(requests).toBe(5)
  requests = 0
  await db.tasks.bulkPut(Array.from({ length: 50 }, (_, i) => row('bulk', String(i))))
  expect.soft(requests).toBe(54)
  expect(await sync.stats()).toMatchObject({ pending: 51, conflicts: 0 })
  expect(await db.metadata(['pending', 'tasks', 'a'])).toMatchObject({ value: row('update') })
})

test('a matching offline 1.1.0 binding still pins its user before the first push', async () => {
  const db = open()
  await db.run(
    [],
    [
      (tx, next) => {
        tx.objectStore('$quark').put(
          JSON.stringify([options.endpoint, 'demo', 'alice', ['tasks']]),
          'binding',
        )
        next()
      },
    ],
  )
  const calls: (string | null)[] = []
  const sync = client(db, {
    userId: 'alice',
    fetch: async (url) => {
      calls.push(action(url))
      return Response.json({ id: 'bob' })
    },
  })
  await db.tasks.put(row('offline'))
  await expect(sync.flush()).rejects.toThrow('mismatch')
  expect(calls).toEqual(['session'])
  expect((await sync.stats()).pending).toBe(1)
})

test('a lost create, edit and delete replay unchanged twice before the newest edits', async () => {
  const endpoint = await serve()
  const db = open(),
    peer = open()
  const other = client(peer, { endpoint })
  await peer.tasks.bulkPut([row('before', 'b'), row('delete', 'c')])
  await other.flush()
  const pushes: Operation[][] = []
  const first = client(db, { endpoint, fetch: lost(2, pushes) })
  await first.start()
  await db.tasks.put(row('H'))
  await db.tasks.bulkPut([row('He'), row('edit', 'b')])
  await db.tasks.delete('c')
  await expect(first.flush()).rejects.toThrow('lost answer')
  await db.tasks.put(row('Hel'))
  await db.tasks.delete('b')
  await db.tasks.put(row('again', 'c'))
  await expect(first.flush()).rejects.toThrow('lost answer')
  expect(pushes[1]).toEqual(pushes[0])
  expect(pushes[0].map((op) => op.value)).toEqual([row('He'), row('edit', 'b'), null])
  first.dispose()
  db.close()
  const next = open(db.name)
  const sync = client(next, { endpoint, fetch: lost(0, pushes) })
  await next.tasks.put(row('Hello'))
  await other.flush()
  await peer.tasks.update('a', (r) => ({ ...r, slug: 'from peer' }))
  await other.flush()
  await sync.start()
  await other.flush()
  expect(pushes[2]).toEqual(pushes[0])
  expect(await sync.stats()).toMatchObject({ pending: 0, conflicts: 0 })
  expect(await peer.tasks.toArray()).toEqual([
    { ...row('Hello'), slug: 'from peer' },
    row('again', 'c'),
  ])
  expect(await next.tasks.toArray()).toEqual(await peer.tasks.toArray())
})

test.each([
  'getting token',
  'after session',
  'reading session',
  'before request',
  'after request',
  'reading receipt',
  'before pull',
  'reading page',
])('closing %s preserves the newest edit through a restart', async (cut) => {
  const endpoint = await serve()
  // A push needs no pull unless the server has a change that this device lacks.
  const peer = open()
  await peer.tasks.put(row('peer', 'b'))
  await client(peer, { endpoint }).start()
  const db = open()
  const sync = client(db, {
    endpoint,
    token: () => {
      if (cut === 'getting token') sync.dispose()
      return 'alice'
    },
    fetch: async (url, init) => {
      const session = action(url) === 'session'
      const push = action(url) === 'push'
      if (push && cut === 'before request') sync.dispose()
      const response = await fetch(url, init)
      if (
        (session && cut === 'after session') ||
        (push && cut === 'after request') ||
        (action(url) === 'pull' && cut === 'before pull')
      )
        sync.dispose()
      if (
        (session && cut === 'reading session') ||
        (push && cut === 'reading receipt') ||
        (action(url) === 'pull' && cut === 'reading page')
      ) {
        const read = response.json.bind(response)
        response.json = async () => {
          const result = await read()
          sync.dispose()
          return result
        }
      }
      return response
    },
  })
  await db.tasks.put(row('one'))
  await sync.start().catch(() => {})
  expect(sync.getStatus()).toMatchObject({ state: 'idle', retries: 0 })
  db.close()
  const copy = open(db.name)
  const next = client(copy, { endpoint })
  await copy.tasks.put(row('two'))
  await next.start()
  const remote = open()
  await client(remote, { endpoint }).start()
  expect(await remote.tasks.get('a')).toEqual(row('two'))
  expect(await next.conflicts()).toEqual([])
})

test('a device that is up to date does not download the rows it has just sent', async () => {
  const endpoint = await serve()
  const db = open(),
    peer = open()
  let requests: string[] = []
  let answered: (() => Promise<unknown>) | undefined
  const sync = client(db, {
    endpoint,
    batchSize: 4,
    fetch: async (url, init) => {
      const name = action(url)!
      requests.push(name === 'pull' ? name + ' ' + body(init).cursor : name)
      const response = await fetch(url, init)
      if (name !== 'push') return response
      await answered?.()
      answered = undefined
      return response
    },
  })
  const other = client(peer, { endpoint })
  const rows = (title: string) => Array.from({ length: 10 }, (_, i) => row(title, String(i)))
  await db.tasks.bulkPut(rows('mine'))
  await sync.flush()
  expect(requests).toEqual(['session', 'push', 'push', 'push'])
  expect(await db.metadata('cursor')).toBe(10)
  expect(sync.getStatus()).toMatchObject({ pending: 0, sent: 10, received: 0 })
  await other.flush()
  expect(await peer.tasks.toArray()).toEqual(rows('mine'))

  // A change that the device lacks has to follow the push.
  await peer.tasks.put(row('theirs', 'x'))
  await other.flush()
  requests = []
  await db.tasks.put(row('again', '0'))
  await sync.flush()
  expect(requests).toEqual(['session', 'push', 'pull 10'])
  expect(await db.tasks.get('x')).toEqual(row('theirs', 'x'))
  expect(await db.metadata('cursor')).toBe(12)

  // So does one that arrives between two batches. The first batch still counts.
  requests = []
  answered = async () => {
    await peer.tasks.put(row('between', 'y'))
    await other.flush()
  }
  await db.tasks.bulkPut(rows('new').slice(0, 8))
  await sync.flush()
  expect(requests).toEqual(['session', 'push', 'push', 'pull 16'])
  expect(await db.tasks.get('y')).toEqual(row('between', 'y'))
  await other.flush()
  expect(await peer.tasks.toArray()).toEqual(await db.tasks.toArray())
  expect(await db.metadata('cursor')).toBe(21)
  expect(await peer.metadata('cursor')).toBe(21)
})

test('a push is followed by a pull after a lost reply or without the previous revision', async () => {
  const endpoint = await serve()
  const db = open()
  let requests: (string | null)[] = []
  let answer: 'lost' | 'old' | 'null' | undefined = 'lost'
  const sync = client(db, {
    endpoint,
    fetch: async (url, init) => {
      requests.push(action(url))
      const response = await fetch(url, init)
      if (action(url) !== 'push' || !answer) return response
      if (answer === 'lost') throw Error('lost answer')
      const { previous, ...reply } = (await response.json()) as { previous: number }
      expect(previous).toBe(answer === 'old' ? 1 : 2)
      return Response.json(answer === 'old' ? reply : { ...reply, previous: null })
    },
  })
  await db.tasks.put(row('one'))
  await expect(sync.flush()).rejects.toThrow('lost answer')
  answer = undefined
  await sync.flush()
  expect(requests).toEqual(['session', 'push', 'session', 'push', 'pull'])
  for (const [i, server] of (['old', 'null'] as const).entries()) {
    requests = []
    answer = server
    await db.tasks.put(row(server))
    await sync.flush()
    expect(requests).toEqual(['session', 'push', 'pull'])
    expect(await db.metadata('cursor')).toBe(i + 2)
  }
  expect(await sync.stats()).toMatchObject({ pending: 0, conflicts: 0 })
})

test('a full workspace refuses a few requests, not one per row, and still gives and takes changes', async () => {
  const quota = { file: ':memory:', maxStorage: 20000 }
  const server = createSyncServer({ ...quota, authorize: (id) => ({ id, role: 'owner' }) })
  clean.push(() => server.close())
  const endpoint = await server.listen()
  const db = open(),
    peer = open()
  const other = client(peer, { endpoint })
  await peer.tasks.put(row('x'.repeat(10000), 'old'))
  await other.flush()
  let refused = 0
  const sync = client(db, {
    endpoint,
    fetch: async (url, init) => {
      const response = await fetch(url, init)
      if (response.status === 507) refused++
      return response
    },
  })
  const full = async () => {
    refused = 0
    await expect(sync.flush()).rejects.toMatchObject({ status: 507 })
    expect(refused).toBeLessThan(15)
    return (await sync.stats()).pending
  }
  await sync.flush()
  await peer.tasks.put(row('from peer', 'peer'))
  await other.flush()

  await db.tasks.bulkPut(
    Array.from({ length: 600 }, (_, i) => row('y'.repeat(300), 'n' + String(i).padStart(3, '0'))),
  )
  await db.tasks.put(row('fits', 'small'))
  await db.tasks.delete('old')
  const pending = await full()
  expect(await db.tasks.get('peer')).toEqual(row('from peer', 'peer'))
  // The deletion made room for more rows. After those the workspace is full again.
  const left = await full()
  expect(left).toBeLessThan(pending - 10)
  expect(await full()).toBe(left)
  await other.flush()
  expect(await peer.tasks.get('old')).toBeUndefined()
  expect(await peer.tasks.get('small')).toEqual(row('fits', 'small'))
  expect(await sync.conflicts()).toEqual([])
})

test('a full workspace still answers for an operation whose reply was lost', async () => {
  const server = createSyncServer({
    file: ':memory:',
    maxStorage: 1000,
    authorize: (id) => ({ id, role: 'owner' }),
  })
  clean.push(() => server.close())
  const endpoint = await server.listen()
  const db = open(),
    peer = open()
  const pushes: Operation[][] = []
  const sync = client(db, { endpoint, fetch: lost(1, pushes) })
  const other = client(peer, { endpoint })
  await db.tasks.put(row('z'.repeat(400), 'z'))
  await expect(sync.flush()).rejects.toThrow('lost answer')
  await other.flush()
  await peer.tasks.update('z', { slug: 'peer' })
  await other.flush()

  // The second of these is refused and needs less space than the row above.
  await db.tasks.bulkPut([row('a'.repeat(390), 'a'), row('b'.repeat(390), 'b')])
  await db.tasks.update('z', { title: 'Z'.repeat(400) })
  await db.tasks.put(row('c'.repeat(395), 'c'))
  await expect(sync.flush()).rejects.toMatchObject({ status: 507 })
  // Only the receipt of the first title tells that the new one replaces it.
  expect(await sync.conflicts()).toEqual([])
  await sync.flush().catch(() => {})
  await other.flush()
  const latest = { ...row('Z'.repeat(400), 'z'), slug: 'peer' }
  expect(await db.tasks.get('z')).toEqual(latest)
  expect(await peer.tasks.get('z')).toEqual(latest)
})

test.each<[string, (db: DB) => Promise<unknown>]>([
  ['a new row', (db) => db.tasks.put(row(''))],
  [
    'the deletion of a row that was never sent',
    async (db) => {
      await db.tasks.put(row(''))
      await db.tasks.delete('a')
    },
  ],
])('%s that a full workspace refuses does not hold back an edit that fits', async (_, first) => {
  // The server counts a document, its table and key and 32 bytes, so the row z takes 61 of
  // these. The other 43 are too few for any new row, but let that document grow by 40.
  const server = createSyncServer({
    file: ':memory:',
    maxStorage: 104,
    authorize: (id) => ({ id, role: 'owner' }),
  })
  clean.push(() => server.close())
  const endpoint = await server.listen()
  const db = open(),
    peer = open()
  const sync = client(db, { endpoint })
  await db.tasks.put(row('', 'z'))
  await sync.flush()
  await first(db)
  await db.tasks.put(row('z'.repeat(40), 'z'))
  await expect(sync.flush()).rejects.toMatchObject({ status: 507 })
  await client(peer, { endpoint }).flush()
  expect(await peer.tasks.toArray()).toEqual([row('z'.repeat(40), 'z')])
  expect(await sync.stats()).toMatchObject({ pending: 1, conflicts: 0 })
})

test('a server that stores every version can refuse a large edit and still take small rows', async () => {
  const endpoint = await serve()
  const db = open(),
    peer = open()
  let full = false
  const sync = client(db, {
    endpoint,
    // The log of 1.1.0 needs room for the whole document, even if the row does not grow.
    fetch: async (url, init) =>
      full && action(url) === 'push' && String(init!.body).length > 1000
        ? new Response('', { status: 507 })
        : fetch(url, init),
  })
  await db.tasks.put(row('a'.repeat(1000)))
  await sync.flush()
  full = true
  await db.tasks.put(row('b'.repeat(1000)))
  await db.tasks.put(row('fits', 'small'))
  await expect(sync.flush()).rejects.toMatchObject({ status: 507 })
  await client(peer, { endpoint }).flush()
  expect(await peer.tasks.toArray()).toEqual([row('a'.repeat(1000)), row('fits', 'small')])
  expect(await sync.stats()).toMatchObject({ pending: 1, conflicts: 0 })
})

test('another tab without locks replays an outstanding push before merging a pulled revision', async () => {
  vi.stubGlobal('navigator', {})
  const endpoint = await serve()
  const db = open(),
    b = open(db.name)
  let pulled!: () => void, release!: () => void
  const pulls = new Promise<void>((ok) => {
      pulled = ok
    }),
    resume = new Promise<void>((ok) => {
      release = ok
    })
  const pushes: Operation[][] = []
  const slow = client(b, {
    endpoint,
    fetch: async (url, init) => {
      if (action(url) === 'pull') {
        pulled()
        await resume
      }
      return lost(0, pushes)(url, init)
    },
  })
  const first = client(db, { endpoint, fetch: lost(1, pushes) })
  const read = slow.flush()
  await pulls
  await db.tasks.put(row('He'))
  await expect(first.flush()).rejects.toThrow('lost answer')
  await b.tasks.put(row('Hello'))
  release()
  await read
  await Promise.all([first.flush(), slow.flush()])
  expect(pushes[1]).toEqual(pushes[0])
  expect(await slow.stats()).toMatchObject({ pending: 0, conflicts: 0 })
  expect(await db.tasks.get('a')).toEqual(row('Hello'))
})

test('a lost conflict response uses the latest local value when the receipt is retried', async () => {
  const endpoint = await serve(),
    a = open(),
    b = open()
  const pushes: Operation[][] = []
  const sync = client(a, { endpoint, fetch: lost(1, pushes) })
  const other = client(b, { endpoint })
  await b.tasks.put(row('colleague'))
  await other.flush()
  await a.tasks.put(row('mine'))
  await expect(sync.flush()).rejects.toThrow('lost answer')
  await a.tasks.put(row('latest'))
  await sync.flush()
  expect(pushes[1]).toEqual(pushes[0])
  expect(await sync.conflicts()).toMatchObject([
    { local: row('latest'), remote: { value: row('colleague') } },
  ])
})

test('a superseded refusal does not strand a replacement written in flight', async () => {
  const endpoint = await serve(),
    a = open()
  const pushes: Operation[][] = []
  const sync = client(a, {
    endpoint,
    fetch: async (url, init) => {
      if (action(url) === 'push' && !pushes.length) {
        await a.tasks.put(row('fixed'))
      }
      return lost(0, pushes)(url, init)
    },
  })
  await a.tasks.put({ ...row('bad'), extra: { $attachment: 'a'.repeat(64) } })
  await sync.flush()
  expect(pushes.map(([op]) => op.value?.title)).toEqual(['bad', 'fixed'])
  expect(await sync.stats()).toMatchObject({ pending: 0, conflicts: 0 })
})

const change = (revision: number, value: Task | null, key = value?.id ?? 'a'): Remote => ({
  revision,
  value,
  table: 'tasks',
  key,
})
const page = (changes: Remote[], more = false) => ({
  changes,
  cursor: changes.at(-1)?.revision ?? 0,
  more,
})
function mock(
  pull: (request: { cursor: number; snapshot: boolean; limit: number }) => unknown,
): typeof fetch {
  return async (url, init) => Response.json(action(url) === 'pull' ? pull(body(init)) : { id: 'alice' })
}
test('one commit per page includes the cursor, repeated rows, a unique clash and deletion', async () => {
  const db = open()
  const seen: number[] = [],
    renders: Task[][] = [],
    limits: number[] = []
  clean.push(db.observe((e) => seen.push(e.changes.length)))
  const sub = live(db.tasks).subscribe((rows) => renders.push(rows))
  clean.push(sub.unsubscribe)
  await vi.waitFor(() => expect(renders).toEqual([[]]))
  const sync = client(db, {
    fetch: mock(({ cursor, limit }) => {
      limits.push(limit)
      return cursor
        ? page([change(6, row('end', 'c'))])
        : page(
            [
              change(1, { ...row('one'), slug: 'x' }),
              change(2, { ...row('two', 'b'), slug: 'x' }),
              change(3, row('again')),
              change(4, null),
              change(5, row('rest', 'c')),
            ],
            true,
          )
    }),
  })
  await sync.flush()
  expect(seen).toEqual([4, 1])
  expect(renders).toHaveLength(3)
  expect(renders.at(-1)).toEqual([row('end', 'c')])
  expect(await sync.conflicts()).toMatchObject([
    { remote: { key: 'b' }, local: null, fields: ['slug'] },
  ])
  expect(limits.every((n) => n > 64)).toBe(true)
  expect(await db.metadata('cursor')).toBe(6)
})
test('a document that names another key becomes a conflict and the page still commits', async () => {
  const db = open()
  const sync = client(db, {
    fetch: mock(() =>
      page([change(1, row('new')), change(2, row('wrong'), 'bad'), change(3, row('last', 'c'))]),
    ),
  })
  await sync.flush()
  // The stray document names row a. It must not replace that row or appear under its own key.
  expect(await db.tasks.toArray()).toEqual([row('new'), row('last', 'c')])
  expect(await db.metadata('cursor')).toBe(3)
  const [conflict] = await sync.conflicts()
  expect(conflict).toMatchObject({
    base: null,
    local: null,
    remote: { key: 'bad', revision: 2, value: row('wrong') },
    fields: ['id'],
  })
  expect(sync.getStatus()).toMatchObject({ state: 'ready', conflicts: 1 })
  await expect(sync.resolve(conflict, 'remote')).rejects.toThrow('Primary key mismatch')
  // Seeing the same revisions again changes nothing.
  await sync.flush()
  expect(await db.tasks.toArray()).toEqual([row('new'), row('last', 'c')])
  expect(await sync.conflicts()).toEqual([conflict])
})
test('only the final snapshot page advances the stored cursor, with one notification per page', async () => {
  const db = open(),
    calls = vi.fn()
  clean.push(db.observe(calls))
  let mid: unknown
  const sync = client(db, {
    fetch: async (url, init) => {
      if (action(url) !== 'pull') return Response.json({ id: 'alice' })
      const { cursor, snapshot } = body(init)
      if (!snapshot) return Response.json({ expired: true })
      if (!cursor) return Response.json(page([change(1, row('a')), change(2, row('b', 'b'))], true))
      mid = await db.metadata('cursor')
      return Response.json(page([change(3, row('end'))]))
    },
  })
  await sync.flush()
  expect(mid).toBeUndefined()
  expect(await db.metadata('cursor')).toBe(3)
  expect(calls).toHaveBeenCalledTimes(2)
})

function locks() {
  const tails = new Map<string, Promise<unknown>>()
  vi.stubGlobal('navigator', {
    locks: {
      request(name: string, ...args: unknown[]) {
        const fn = args.at(-1) as (lock: { name: string } | null) => Promise<void>
        const last = tails.get(name)
        if ((args[0] as LockOptions).ifAvailable && last) return Promise.resolve().then(() => fn(null))
        const done = (last ?? Promise.resolve()).then(() => fn({ name }))
        const tail = done.catch(() => {})
        tails.set(name, tail)
        void tail.then(() => {
          if (tails.get(name) === tail) tails.delete(name)
        })
        return done
      },
    },
  })
}
function stream() {
  const streams: ReadableStreamDefaultController<Uint8Array>[] = []
  const active = new Set<AbortSignal>()
  let sessions = 0,
    revision = 0
  const fetch: typeof globalThis.fetch = async (url, init) => {
    if (action(url) === 'events') {
      const signal = init!.signal!
      active.add(signal)
      signal.addEventListener('abort', () => active.delete(signal))
      return new Response(
        new ReadableStream({
          start(c) {
            streams.push(c)
          },
        }),
      )
    }
    if (action(url) === 'session') {
      sessions++
      return Response.json({ id: 'alice' })
    }
    if (action(url) === 'push') {
      const [op] = body(init).operations
      const next = change(++revision, op.value)
      emit('id: ' + revision + '\ndata: change\n\n')
      await delay(80)
      return Response.json({ results: [{ id: op.id, remote: next }] })
    }
    return Response.json(page(revision ? [change(revision, row(String(revision)))] : []))
  }
  function emit(text: string) {
    for (const byte of new TextEncoder().encode(text)) streams.at(-1)!.enqueue(Uint8Array.of(byte))
  }
  return { streams, active, fetch, emit, advance: () => ++revision, count: () => sessions }
}
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const wait = (check: () => unknown) => vi.waitFor(check, { timeout: 1500, interval: 10 })
test('six tabs share a stream and hand it off on stop, dispose, hide and return', async () => {
  locks()
  const events = stream(),
    name = crypto.randomUUID()
  const tabs = Array.from({ length: 6 }, () => {
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible', hidden: false })
    vi.stubGlobal('document', doc)
    const db = open(name)
    const sync = client(db, { automatic: true, fetch: events.fetch })
    return { doc, sync, db }
  })
  for (const { sync, doc } of tabs) {
    vi.stubGlobal('document', doc)
    await sync.start()
  }
  await delay(50)
  expect(events.active.size).toBe(1)
  const [a, b, c] = tabs
  a.sync.stop()
  await wait(() => expect(events.streams).toHaveLength(2))
  b.sync.dispose()
  await wait(() => expect(events.streams).toHaveLength(3))
  c.doc.visibilityState = 'hidden'
  c.doc.hidden = true
  c.doc.dispatchEvent(new Event('visibilitychange'))
  await wait(() => expect(events.streams).toHaveLength(4))
  events.advance()
  c.doc.visibilityState = 'visible'
  c.doc.hidden = false
  c.doc.dispatchEvent(new Event('visibilitychange'))
  await wait(async () => expect(await c.db.tasks.get('a')).toEqual(row('1')))
  await delay(80)
  expect(events.streams).toHaveLength(4)
  expect(events.active.size).toBe(1)
})
test('a reconnect fills the gap, even with legacy ready comments and byte-split change events', async () => {
  vi.stubGlobal('navigator', {})
  const events = stream()
  const db = open(),
    sync = client(db, { automatic: true, fetch: events.fetch })
  await sync.start()
  await wait(() => expect(events.active.size).toBe(1))
  events.advance()
  events.streams[0].close()
  await wait(() => expect(events.streams).toHaveLength(2))
  events.emit(': ready\r\n\r\n')
  await wait(async () => expect(await db.tasks.get('a')).toEqual(row('1')))
  events.advance()
  events.emit(': café\ndata: change\n\n')
  await wait(async () => expect(await db.tasks.get('a')).toEqual(row('2')))
})
test('ready and change ids skip empty cycles, even when a push response is slow', async () => {
  const events = stream(),
    db = open()
  const sync = client(db, { automatic: true, fetch: events.fetch })
  await sync.start()
  await wait(() => expect(events.active.size).toBe(1))
  events.emit('event: ready\nid: 0\ndata: ready\n\n')
  await delay(100)
  expect(events.count()).toBe(1)
  await db.tasks.put(row('local'))
  await wait(() => expect(sync.getStatus()).toMatchObject({ state: 'ready', sent: 1 }))
  await delay(130)
  expect(events.count()).toBe(2)
  events.advance()
  events.emit('id: 2\r\ndata: change\r\n\r\n')
  await wait(async () => expect(await db.tasks.get('a')).toEqual(row('2')))
  await delay(120)
  expect(events.count()).toBe(3)
})
test('event failures back off with jitter, cap the delay, and reset after a stable connection', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  const timer = vi.spyOn(globalThis, 'setTimeout')
  let attempts = 0
  const events = stream()
  const sync = client(open(), {
    automatic: true,
    interval: 900000,
    fetch: async (url, init) => {
      if (action(url) === 'events' && ++attempts !== 10) return new Response(null, { status: 403 })
      return events.fetch(url, init)
    },
  })
  await sync.start()
  const tick = async () => {
    await vi.advanceTimersByTimeAsync(0)
    const wait = Number(timer.mock.calls.filter(([, ms]) => Number(ms) <= 60000).at(-1)?.[1])
    expect(wait).toBeGreaterThan(0)
    await vi.advanceTimersByTimeAsync(wait)
    return wait
  }
  const first = await tick()
  expect(await tick()).toBe(first * 2)
  for (let i = 0; i < 7; i++) await tick()
  expect(attempts).toBe(10)
  await vi.advanceTimersByTimeAsync(5000)
  events.streams[0].close()
  await vi.advanceTimersByTimeAsync(0)
  expect(attempts).toBe(11)
  expect(await tick()).toBe(first)
})

test('only the replicated copy omits optional properties and preserves own __proto__ data', async () => {
  const endpoint = await serve(),
    db = open(),
    peer = open()
  const sync = client(db, { endpoint })
  const value = {
    id: 'a',
    extra: Object.assign(Object.create(null), {
      optional: undefined,
      nested: [{ due: undefined }],
      ['__proto__']: { safe: true },
    }),
  }
  await db.tasks.put(value)
  await sync.flush()
  await client(peer, { endpoint }).start()
  expect(await peer.tasks.get('a')).toStrictEqual({
    id: 'a',
    extra: { nested: [{}], ['__proto__']: { safe: true } },
  })
  expect(Object.hasOwn((await db.tasks.get('a'))!.extra as object, 'optional')).toBe(true)
  expect(await sync.stats()).toMatchObject({ pending: 0, conflicts: 0 })
})
const cycle: Record<string, unknown> = {}
cycle.self = cycle
test.each([
  [NaN, 'NaN'],
  [Infinity, 'Infinity'],
  [1n, 'bigint'],
  [() => 1, 'function'],
  [Symbol('x'), 'symbol'],
  [new Date(), 'Date'],
  [new Map(), 'Map'],
  [new Uint8Array(2), 'Uint8Array'],
  [[undefined], 'undefined'],
  [Array(1), 'hole'],
  [cycle, 'circular'],
] as const)('invalid field %# names its table, key, path and kind', async (extra, kind) => {
  const db = open()
  client(db, {})
  const message = new RegExp('tasks "bad".*extra\\[0\\]\\.due.*' + kind + '.*JSON', 'i')
  await expect(
    db.tasks.bulkPut([row('valid'), { id: 'bad', extra: [{ due: extra }] }]),
  ).rejects.toThrow(message)
  expect(await db.tasks.count()).toBe(0)
  await db.tasks.put(row('old', 'bad'))
  await expect(db.tasks.update('bad', (r) => ({ ...r, extra: [{ due: extra }] }))).rejects.toThrow(
    message,
  )
  expect(await db.tasks.get('bad')).toEqual(row('old', 'bad'))
})
type TaskStore = Transaction<{ tasks: typeof tasks }, 'tasks'>['tasks']
const writes: [string, (store: TaskStore, extra: unknown) => PromiseLike<unknown>][] = [
  ['put', (s, extra) => s.put({ id: 'a', extra })],
  ['add', (s, extra) => s.add({ id: 'a', extra })],
  ['bulkPut', (s, extra) => s.bulkPut([row('valid', 'b'), { id: 'a', extra }])],
  ['update function', (s, extra) => s.update('a', (r) => ({ ...r, extra }))],
  ['update patch', (s, extra) => s.update('a', { extra })],
  ['updateAll function', (s, extra) => s.updateAll((r) => ({ ...r, extra }))],
  ['updateAll patch', (s, extra) => s.updateAll({ extra })],
]
for (const [name, write] of writes) {
  test.each([
    ['a Date', new Date(0)],
    ['a Map', new Map()],
    ['NaN', NaN],
    ['bigint', 1n],
    ['function', () => 1],
    ['symbol', Symbol('x')],
  ] as const)(name + ' rejects %s directly and rolls back awaited writes', async (kind, extra) => {
    const db = open()
    const before = name === 'add' ? [] : [row('original')]
    await db.tasks.bulkPut(before)
    const sync = client(db, {})
    const revision = await db.metadata('revision')
    const message = new RegExp(
      '^tasks "a": extra is ' + kind + '\\. Synchronized documents need plain JSON values\\.$',
    )
    async function unchanged() {
      expect(await db.tasks.toArray()).toEqual(before)
      expect(await db.metadata('revision')).toBe(revision)
      expect((await sync.stats()).pending).toBe(0)
    }
    await expect(write(db.tasks, extra)).rejects.toThrow(message)
    await unchanged()
    await expect(
      db.transaction(['tasks'], async (tx) => {
        await tx.tasks.put(row('earlier', 'z'))
        await write(tx.tasks, extra)
      }),
    ).rejects.toThrow(message)
    await unchanged()
  })
}

test('hooks receive the stored snapshot of each update even when accessors change', async () => {
  const endpoint = await serve(),
    db = open(),
    peer = open()
  const sync = client(db, { endpoint })
  await db.tasks.bulkPut([row('one'), row('two', 'b')])
  let reads = 0
  const edit = (r: Task) => ({
    ...r,
    get extra() {
      return ++reads
    },
  })
  await db.tasks.update('a', edit)
  await db.tasks.where({ id: 'b' }).updateAll(edit)
  expect(reads).toBe(2)
  await sync.flush()
  await client(peer, { endpoint }).start()
  expect(await peer.tasks.toArray()).toEqual(await db.tasks.toArray())
})

test('patches, selection writes, awaited edits and multi-entry changes replicate between devices', async () => {
  const endpoint = await serve(),
    a = open(),
    b = open()
  const first = client(a, { endpoint }),
    second = client(b, { endpoint })
  async function replicate() {
    await first.flush()
    await second.flush()
    expect(await b.tasks.toArray()).toEqual(await a.tasks.toArray())
  }
  await a.tasks.bulkPut([row('one'), row('two', 'b'), row('three', 'c')])
  await replicate()
  await a.tasks.update('a', { title: 'patched' })
  await replicate()
  expect(await b.tasks.get('a')).toEqual(row('patched'))
  await a.tasks.between('id', 'a', 'b').updateAll({ tags: ['shared'] })
  await replicate()
  expect(await b.tasks.where({ tags: 'shared' }).count()).toBe(2)
  await a.tasks.where({ tags: 'shared' }).updateAll((r) => ({ ...r, title: r.title + '!' }))
  await replicate()
  await a.transaction(['tasks'], async (tx) => {
    const task = await tx.tasks.get('a')
    await tx.tasks.update('c', { title: task!.title, tags: ['old'] })
    await tx.tasks.add(row('four', 'd'))
  })
  await replicate()
  expect(await b.tasks.get('c')).toEqual({ ...row('patched!', 'c'), tags: ['old'] })
  await a.tasks.where({ tags: 'shared' }).deleteAll()
  await replicate()
  expect(await b.tasks.count()).toBe(2)
  await b.tasks.update('c', { tags: ['remote', 'shared'] })
  await second.flush()
  await first.flush()
  expect(await a.tasks.toArray()).toEqual(await b.tasks.toArray())
  expect(await a.tasks.where({ tags: 'old' }).count()).toBe(0)
  expect(await a.tasks.where({ tags: 'remote' }).first()).toEqual(await b.tasks.get('c'))
})

test('resolve validates the chosen document and keeps undefined locally only', async () => {
  const endpoint = await serve(),
    a = open(),
    b = open()
  const sync = client(a, { endpoint }),
    peer = client(b, { endpoint })
  await a.tasks.put(row('one'))
  await b.tasks.put(row('two'))
  await peer.flush()
  await sync.flush()
  const [conflict] = await sync.conflicts()
  await expect(sync.resolve(conflict, { id: 'a', extra: new Date() })).rejects.toThrow(
    /tasks "a".*extra.*Date/,
  )
  await sync.resolve(conflict, { ...row('merged'), extra: undefined })
  await sync.flush()
  await peer.flush()
  expect(await a.tasks.get('a')).toStrictEqual({ ...row('merged'), extra: undefined })
  expect(await b.tasks.get('a')).toStrictEqual(row('merged'))
})

test('changing endpoint, userId and tables replays old rows once across overlapping app versions', async () => {
  const endpoint = await serve(),
    db = open(),
    peer = open()
  const both = ['notes', 'tasks'] as const
  const seed = client(peer, { endpoint, tables: both })
  await peer.notes.put(row('early'))
  await peer.tasks.put(row('late'))
  await seed.flush()
  const old = client(db, { endpoint })
  await old.start()
  const seen: string[] = []
  clean.push(db.observe((e) => seen.push(...e.changes.map((c) => c.table))))
  const next = open(db.name)
  const sync = client(next, { endpoint: endpoint + '/', tables: both, userId: 'alice' })
  await sync.start()
  expect(await next.notes.get('a')).toEqual(row('early'))
  expect(seen).toEqual(['notes'])
  expect(await db.metadata('binding')).toEqual(JSON.stringify([endpoint + '/', 'demo', 'alice', both]))
  await next.notes.put(row('new', 'n'))
  await db.tasks.put(row('edit', 't'))
  await old.flush()
  expect(await old.stats()).toMatchObject({ pending: 1 })
  await sync.flush()
  await seed.flush()
  expect(await peer.notes.get('n')).toEqual(row('new', 'n'))
  expect(await peer.tasks.get('t')).toEqual(row('edit', 't'))
  const wrong = open(db.name)
  const liar = client(wrong, { endpoint, userId: 'bob' })
  await expect(liar.flush()).rejects.toThrow('separate')
  await expect(wrong.tasks.put(row('no'))).rejects.toThrow('separate')
  liar.dispose()
  await expect(client(wrong, { endpoint, token: () => 'bob' }).flush()).rejects.toThrow('mismatch')
})

test('startup adopts only untracked rows, including after a crash, and does not scan on every flush', async () => {
  const endpoint = await serve(),
    db = open(),
    peer = open()
  const other = client(peer, { endpoint })
  await peer.tasks.bulkPut([row('equal'), row('remote', 'b')])
  await other.flush()
  await db.tasks.bulkPut([row('equal'), row('local', 'b'), row('new', 'c')])
  const pushes: Operation[][] = []
  const sync = client(db, { endpoint, fetch: lost(1, pushes) })
  await expect(sync.start()).rejects.toThrow('lost answer')
  expect(await sync.stats()).toMatchObject({ pending: 3 })
  sync.dispose()
  const next = client(db, { endpoint, fetch: lost(0, pushes) })
  await next.start()
  expect(pushes[1]).toEqual(pushes[0])
  expect(await next.conflicts()).toMatchObject([
    { local: row('local', 'b'), remote: { value: row('remote', 'b') } },
  ])
  const raw = open(db.name)
  await raw.tasks.put(row('plain', 'd'))
  await next.flush()
  await other.flush()
  expect(await peer.tasks.get('d')).toBeUndefined()
  next.stop()
  await next.start()
  await other.flush()
  expect(await peer.tasks.get('d')).toEqual(row('plain', 'd'))
  expect(await peer.tasks.get('c')).toEqual(row('new', 'c'))
  expect(await next.stats()).toMatchObject({ pending: 0, conflicts: 1 })
})
test('a reader skips adoption and a writer uploads only valid rows and sees an actionable error', async () => {
  const endpoint = await serve(),
    db = open()
  await db.tasks.bulkPut([row('ok'), { id: 'b', extra: new Date() }])
  const reader = open()
  await reader.tasks.put(row('local'))
  const guest = client(reader, { endpoint, token: () => 'guest' })
  await guest.start()
  expect(await guest.stats()).toMatchObject({ pending: 0, sent: 0 })
  const sync = client(db, { endpoint })
  await expect(sync.start()).rejects.toThrow(/tasks "b".*extra.*Date/)
  expect(await sync.stats()).toMatchObject({ pending: 0, sent: 1 })
})
test('a legacy binding and pending row upgrade without re-enqueuing bases or conflicts', async () => {
  const endpoint = await serve(),
    db = open()
  await db.tasks.bulkPut([row('known'), row('send', 'b'), row('review', 'c')])
  const pending = { table: 'tasks', key: 'b', value: row('send', 'b'), id: 'legacy' }
  const conflict = {
    base: null,
    local: row('review', 'c'),
    remote: change(1, row('remote', 'c')),
    fields: ['title'],
  }
  await db.run(
    [],
    [
      (tx, next) => {
        const s = tx.objectStore('$quark')
        s.put(JSON.stringify(['old', 'demo', '', ['tasks']]), 'binding')
        s.put('alice', 'principal')
        s.put(change(1, row('known')), ['base', 'tasks', 'a'])
        s.put(pending, ['pending', 'tasks', 'b'])
        s.put(conflict, ['conflict', 'tasks', 'c'])
        next()
      },
    ],
  )
  const pushes: Operation[][] = []
  const sync = client(db, { endpoint, userId: 'alice', fetch: lost(1, pushes) })
  await expect(sync.start()).rejects.toThrow('lost answer')
  expect(pushes).toEqual([[{ ...pending, revision: 0 }]])
  await db.tasks.put(row('latest', 'b'))
  expect(await db.metadata(['pending', 'tasks', 'b'])).toMatchObject({ value: row('latest', 'b') })
  expect(await sync.conflicts()).toEqual([conflict])
  expect(await db.metadata(['base', 'tasks', 'a'])).toEqual(change(1, row('known')))
})

test('1.1.0 can push the entire queue after rollback and its acknowledgements survive upgrade', async () => {
  const endpoint = await serve()
  const db = open()
  const sync = client(db, {
    endpoint,
    fetch: async (url, init) => {
      if (action(url) === 'push') throw Error('offline')
      return fetch(url, init)
    },
  })
  await db.tasks.bulkPut([row('first'), row('reserved', 'b')])
  await expect(sync.flush()).rejects.toThrow('offline')
  await db.tasks.bulkPut([row('latest'), row('unsent', 'c')])
  sync.dispose()
  db.close()

  // 1.1.0 spreads each pending record into the request and takes only the revision from the base.
  const legacy = open(db.name)
  const operations: Operation[] = []
  for (const key of ['a', 'b', 'c']) {
    const edit = await legacy.metadata<Omit<Operation, 'revision'>>(['pending', 'tasks', key])
    const base = await legacy.metadata<Remote & { sent?: Operation }>(['base', 'tasks', key])
    if (key === 'a') expect(base?.sent?.value).toEqual(row('first'))
    operations.push({ ...edit!, revision: base?.revision ?? 0 })
  }
  const values = [row('latest'), row('reserved', 'b'), row('unsent', 'c')]
  expect(operations).toEqual(values.map((value) => ({ ...change(0, value), id: expect.any(String) })))
  const response = await fetch(endpoint + '/v1?workspace=demo&action=push', {
    method: 'POST',
    headers: { authorization: 'Bearer alice', 'content-type': 'application/json' },
    body: JSON.stringify({ operations }),
  })
  expect(response.ok).toBe(true)
  const { results } = await response.json()
  expect(results).toEqual(operations.map(({ id }, i) => ({ id, remote: change(i + 1, values[i]) })))
  await legacy.run(
    [],
    [
      (tx, next) => {
        const store = tx.objectStore('$quark')
        for (const { remote } of results) {
          store.delete(['pending', 'tasks', remote.key])
          store.put(remote, ['base', 'tasks', remote.key])
        }
        next()
      },
    ],
  )
  legacy.close()

  const again = open(db.name)
  const pushes: Operation[][] = []
  const upgraded = client(again, { endpoint, fetch: lost(0, pushes) })
  await upgraded.flush()
  expect(pushes).toEqual([])
  expect(await upgraded.stats()).toMatchObject({ pending: 0, conflicts: 0 })
  expect(await again.tasks.toArray()).toEqual(values)
})

test('an offline 1.1.0 edit keeps the lost attempt until its receipt is recovered', async () => {
  const endpoint = await serve()
  const db = open()
  const pushes: Operation[][] = []
  const first = client(db, { endpoint, fetch: lost(1, pushes) })
  await db.tasks.put(row('sent'))
  await expect(first.flush()).rejects.toThrow('lost answer')
  first.dispose()
  const edit = { id: 'legacy', table: 'tasks', key: 'a', value: row('latest') }
  await db.run(
    ['tasks'],
    [
      (tx, next) => {
        tx.objectStore('tasks').put(edit.value)
        tx.objectStore('$quark').put(edit, ['pending', 'tasks', 'a'])
        next()
      },
    ],
  )
  const upgraded = client(db, { endpoint, fetch: lost(0, pushes) })
  await upgraded.flush()
  expect(pushes.slice(1)).toEqual([pushes[0], [{ ...edit, revision: 1 }]])
  expect(await upgraded.stats()).toMatchObject({ pending: 0, conflicts: 0 })
  expect(await db.tasks.get('a')).toEqual(edit.value)
})

test.each([0, 9])(
  'a 1.1.0 base at revision %i cannot replay an attempt from another revision',
  async (revision) => {
    const db = open()
    const sent = { ...change(4, row('obsolete')), id: 'obsolete' }
    const edit = { id: 'legacy', table: 'tasks', key: 'a', value: row('latest') }
    await db.tasks.put(edit.value)
    await db.run(
      [],
      [
        (tx, next) => {
          const store = tx.objectStore('$quark')
          // A 1.1.0 restore spreads the old base, including fields it does not understand.
          store.put({ ...change(revision, revision ? row('acknowledged') : null), sent }, [
            'base',
            'tasks',
            'a',
          ])
          store.put(edit, ['pending', 'tasks', 'a'])
          next()
        },
      ],
    )
    const pushes: Operation[] = []
    const sync = client(db, {
      fetch: async (url, init) => {
        if (action(url) !== 'push') return mock(() => page([]))(url, init)
        const [op] = body(init).operations
        pushes.push(op)
        return Response.json({ results: [{ id: op.id, remote: change(10, op.value) }] })
      },
    })
    await sync.flush()
    expect(pushes).toEqual([{ ...edit, revision }])
    expect(await sync.stats()).toMatchObject({ pending: 0, conflicts: 0 })
  },
)

test('a leftover attempt without a pending edit does not block the next pull', async () => {
  const db = open()
  await db.run(
    [],
    [
      (tx, next) => {
        const known = change(1, row('acknowledged'))
        tx.objectStore('$quark').put({ ...known, sent: { ...known, id: 'old' } }, [
          'base',
          'tasks',
          'a',
        ])
        next()
      },
    ],
  )
  let pulls = 0
  const sync = client(db, {
    fetch: mock(() => {
      if (++pulls > 1) throw Error('repeated pull')
      return page([change(2, row('remote'))])
    }),
  })
  await sync.flush()
  expect(await db.tasks.get('a')).toEqual(row('remote'))
  expect(await sync.stats()).toMatchObject({ pending: 0, conflicts: 0 })
})

test('a throwing listener surfaces once without starving later listeners or wedging flush', async () => {
  const report = vi.fn()
  vi.stubGlobal('reportError', report)
  const db = open()
  const sync = client(db, { fetch: mock(() => page([])) })
  const bad = Error('listener')
  const listener = vi.fn()
  sync.subscribe((state) => {
    if (state.state === 'syncing' && !report.mock.calls.length) throw bad
  })
  sync.subscribe(listener)
  await sync.flush()
  await sync.flush()
  expect(report).toHaveBeenCalledWith(bad)
  expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'ready' }))
})
test('stop cancels an active request without charging a retry or leaving an error', async () => {
  const sync = client(open(), {
    fetch: async (_, init) =>
      new Promise((_, reject) => {
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason))
        sync.stop()
      }),
  })
  await sync.start().catch(() => {})
  expect(sync.getStatus()).toMatchObject({ state: 'idle', retries: 0, error: undefined })
})
test('the documented fetch gives up on a dead connection and the next cycle delivers the edit', async () => {
  const endpoint = await serve()
  let hang = true
  const db = open()
  const sync = client(db, {
    endpoint,
    fetch: (url, init) => {
      if (String(url).includes('action=events')) return fetch(url, init)
      const signal = AbortSignal.any([init!.signal!, AbortSignal.timeout(hang ? 20 : 5000)])
      if (hang && action(url) === 'push')
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason))
        })
      return fetch(url, { ...init, signal })
    },
  })
  await db.tasks.put(row('kept'))
  await expect(sync.flush()).rejects.toMatchObject({ name: 'TimeoutError' })
  expect(sync.getStatus()).toMatchObject({ state: 'error', pending: 1, retries: 1 })
  hang = false
  await sync.flush()
  expect(sync.getStatus()).toMatchObject({ state: 'ready', pending: 0, retries: 0 })

  const other = open()
  await client(other, { endpoint }).flush()
  expect(await other.tasks.toArray()).toEqual([row('kept')])
})
test('configuration failures identify the individual mistake', () => {
  const db = open()
  expect(() => client(db, { workspace: '' })).toThrow(/workspace/)
  expect(() => client(db, { tables: [] })).toThrow(/table/)
  expect(() => client(db, { tables: ['unknown' as 'tasks'] })).toThrow(/unknown/)
  client(db, {})
  expect(() => client(db, {})).toThrow(/duplicate/)
})

test('a late receipt in one unlocked tab cannot overwrite the next tab’s newer base', async () => {
  vi.stubGlobal('navigator', {})
  const endpoint = await serve(),
    a = open(),
    b = open(a.name)
  const pushes: Operation[][] = []
  const fast = client(b, { endpoint, fetch: lost(0, pushes) })
  const slow = client(a, {
    endpoint,
    fetch: async (url, init) => {
      const response = await lost(0, pushes)(url, init)
      if (action(url) === 'push' && pushes.length === 1) {
        await b.tasks.put(row('Hello'))
        await fast.flush()
      }
      return response
    },
  })
  await a.tasks.put(row('He'))
  await slow.flush()
  expect(pushes[1]).toEqual(pushes[0])
  expect(pushes[2][0]).toMatchObject({ value: row('Hello'), revision: 1 })
  expect(await a.metadata(['base', 'tasks', 'a'])).toMatchObject({ revision: 2, value: row('Hello') })
  expect(await fast.stats()).toMatchObject({ pending: 0, conflicts: 0 })
})

test('a lost refusal is retried with the original content before the corrected edit', async () => {
  const endpoint = await serve(),
    db = open(),
    pushes: Operation[][] = []
  const sync = client(db, { endpoint, fetch: lost(1, pushes) })
  await db.tasks.put({ ...row('bad'), extra: { $attachment: '1'.repeat(64) } })
  await expect(sync.flush()).rejects.toThrow('lost answer')
  await db.tasks.put(row('fixed'))
  await sync.flush()
  expect(pushes[1]).toEqual(pushes[0])
  expect(pushes[2][0].value).toEqual(row('fixed'))
  expect(await sync.stats()).toMatchObject({ pending: 0, conflicts: 0 })
})

test('an equal startup document preserves local optional fields without a row write', async () => {
  const endpoint = await serve(),
    db = open(),
    peer = open()
  const other = client(peer, { endpoint })
  await peer.tasks.put(row('equal'))
  await other.flush()
  const local = { ...row('equal'), extra: undefined }
  await db.tasks.put(local)
  const seen = vi.fn()
  clean.push(db.observe(seen))
  const sync = client(db, { endpoint })
  await sync.start()
  expect(await sync.stats()).toMatchObject({ sent: 1, pending: 0, conflicts: 0 })
  expect(await db.tasks.get('a')).toStrictEqual(local)
  expect(seen).not.toHaveBeenCalled()
})

// Storing a batch or a page takes this long from now on, whatever the speed of the machine.
function storageTakes(ms: number) {
  let time = 0
  vi.spyOn(performance, 'now').mockImplementation(() => (time += ms))
}

test.each([
  { ms: 10, expected: [128, 256, 512, 1000, 104] },
  { ms: 60, expected: [...Array(15).fill(128), 80] },
])('a full first pull asks for pages that suit storage taking $ms ms', async ({ ms, expected }) => {
  storageTakes(ms)
  const db = open()
  const pages: number[] = [],
    counts: number[] = [],
    positions: number[] = []
  clean.push(db.observe(({ changes }) => counts.push(changes.length)))
  const sync = client(db, {
    fetch: async (url, init) => {
      if (action(url) !== 'pull') return Response.json({ id: 'alice' })
      const { cursor, limit } = body(init)
      const count = Math.min(2000 - cursor, limit)
      pages.push(count)
      positions.push((await db.metadata<number>('cursor')) ?? 0)
      return Response.json(
        page(
          Array.from({ length: count }, (_, i) => {
            const rev = cursor + i + 1
            return change(rev, row('new', String(rev)))
          }),
          cursor + count < 2000,
        ),
      )
    },
  })
  await sync.start()
  expect(pages).toEqual(expected)
  // Each page still commits once, together with its cursor.
  expect(counts).toEqual(pages)
  expect(positions).toEqual(counts.map((_, i) => counts.slice(0, i).reduce((sum, n) => sum + n, 0)))
  expect(await db.metadata('cursor')).toBe(2000)
  expect(await db.tasks.count()).toBe(2000)
})

test.each([
  { name: 'fast storage', ms: 10, expected: [32, 64, 128, 256, 120] },
  { name: 'slow storage', ms: 60, expected: [...Array(18).fill(32), 24] },
  {
    name: 'a server with a lower limit',
    ms: 10,
    maxBatch: 100,
    expected: [32, 64, ...Array(5).fill(100), 4],
  },
  { name: 'an older server', ms: 10, legacy: true, expected: [...Array(18).fill(32), 24] },
  { name: 'a chosen size', ms: 10, batchSize: 250, expected: [250, 250, 100] },
  { name: 'a chosen size over the limit', ms: 10, batchSize: 900, expected: [500, 100] },
])('a large queue goes out in batches that suit $name', async (options) => {
  storageTakes(options.ms)
  const server = createSyncServer({
    file: ':memory:',
    maxBatch: options.maxBatch,
    authorize: (id) => ({ id, role: 'owner' }),
  })
  clean.push(() => server.close())
  const endpoint = await server.listen()
  const db = open(),
    peer = open()
  const batches: number[] = []
  const sync = client(db, {
    endpoint,
    batchSize: options.batchSize,
    fetch: async (url, init) => {
      if (action(url) === 'push') batches.push(body(init).operations.length)
      const response = await fetch(url, init)
      if (action(url) !== 'session' || !options.legacy) return response
      const { maxBatch, ...session } = (await response.json()) as { maxBatch: number }
      expect(maxBatch).toBe(500)
      return Response.json(session)
    },
  })
  const rows = Array.from({ length: 600 }, (_, i) => row('mine', String(i).padStart(3, '0')))
  await db.tasks.bulkPut(rows)
  await sync.flush()
  expect(batches).toEqual(options.expected)
  expect(await sync.stats()).toMatchObject({ pending: 0, sent: 600 })
  await client(peer, { endpoint }).flush()
  expect(await peer.tasks.toArray()).toEqual(rows)
})

test('a hidden page without locks keeps its own stream and reconnects when visible', async () => {
  vi.stubGlobal('navigator', {})
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  vi.stubGlobal('document', doc)
  const db = open(),
    events = stream()
  const first = client(db, { automatic: true, fetch: events.fetch })
  const second = client(open(db.name), { automatic: true, fetch: events.fetch })
  await Promise.all([first.start(), second.start()])
  await wait(() => expect(events.active.size).toBe(2))
  doc.visibilityState = 'hidden'
  doc.dispatchEvent(new Event('visibilitychange'))
  expect(events.active.size).toBe(2)
  events.advance()
  doc.visibilityState = 'visible'
  doc.dispatchEvent(new Event('visibilitychange'))
  await wait(async () => expect(await db.tasks.get('a')).toEqual(row('1')))
  await wait(() => expect(events.streams).toHaveLength(4))
})

test('a paused table keeps its conflict until a bound client can record the resolution', async () => {
  const endpoint = await serve(),
    a = open(),
    b = open()
  const first = client(a, { endpoint }),
    peer = client(b, { endpoint })
  await a.tasks.put(row('mine'))
  await b.tasks.put(row('theirs'))
  await peer.flush()
  await first.flush()
  const [conflict] = await first.conflicts()
  first.dispose()
  const paused = client(a, { endpoint, tables: ['notes'] })
  await expect(paused.resolve(conflict, 'local')).rejects.toThrow(/Inactive/)
  paused.dispose()
  const wrong = client(a, { endpoint, workspace: 'other' })
  await expect(wrong.resolve(conflict, 'remote')).rejects.toThrow(/separate/)
  wrong.dispose()
  const resumed = client(a, { endpoint })
  expect(await resumed.conflicts()).toEqual([conflict])
  await resumed.resolve(conflict, 'local')
  await resumed.flush()
  await peer.flush()
  expect(await b.tasks.get('a')).toEqual(row('mine'))
})

test.each(['edit', 'create', 'delete', 'disjoint', 'overlap', 'reverted field', 'quota'])(
  'C1 replay after receipt eviction preserves the next edit and real conflicts (%s)',
  async (kind) => {
    const server = createSyncServer({
      file: ':memory:',
      receiptRetentionMs: 0,
      maxStorage: kind === 'quota' ? 150 : undefined,
      authorize: (id) => ({ id, role: 'owner' }),
    })
    clean.push(() => server.close())
    const endpoint = await server.listen()
    const db = open(),
      peer = open()
    const other = client(peer, { endpoint })
    const base = { ...row('base'), extra: { n: 0 } }
    if (kind !== 'create') {
      await peer.tasks.put(base)
      await other.flush()
    }
    const pushes: Operation[][] = []
    const sync = client(db, { endpoint, fetch: lost(1, pushes) })
    await sync.start()
    if (kind === 'delete') await db.tasks.delete('a')
    else await db.tasks.put({ ...row('one'), extra: { n: 1 } })
    await expect(sync.flush()).rejects.toThrow('lost answer')
    if (kind !== 'quota') server.compact('demo')
    await other.flush()
    const disjoint = kind === 'disjoint' || kind === 'reverted field'
    if (disjoint || kind === 'overlap') {
      await peer.tasks.update('a', (r) =>
        disjoint ? { ...r, slug: 'peer' } : { ...r, extra: { n: 3 } },
      )
      await other.flush()
    }
    const newest = kind === 'reverted field' ? base : { ...row('two'), extra: { n: 2 } }
    await db.tasks.put(newest)
    await sync.flush()
    expect(pushes[1]).toEqual(pushes[0])
    if (kind === 'overlap') {
      expect(await sync.conflicts()).toMatchObject([
        { fields: ['extra.n'], local: newest, remote: { value: { extra: { n: 3 } } } },
      ])
      await db.tasks.update('a', (r) => ({ ...r, title: 'third' }))
      expect(await sync.conflicts()).toMatchObject([{ fields: ['extra.n'] }])
      await peer.tasks.update('a', (r) => ({ ...r, slug: 'another edit' }))
      await other.flush()
      await sync.flush()
      expect(await sync.conflicts()).toMatchObject([{ fields: ['extra.n'] }])
      return
    }
    expect(await sync.conflicts()).toEqual([])
    await other.flush()
    expect(await peer.tasks.get('a')).toEqual(disjoint ? { ...newest, slug: 'peer' } : newest)
  },
)

test('C1 three authors converge after intervening writes evict a receipt under a 1500-byte quota', async () => {
  const server = createSyncServer({
    file: ':memory:',
    maxStorage: 1500,
    authorize: (id) => ({ id, role: 'owner' }),
  })
  clean.push(() => server.close())
  const endpoint = await server.listen()
  const a = open(),
    b = open(),
    c = open()
  const first = client(a, { endpoint, fetch: lost(1) })
  const second = client(b, { endpoint, token: () => 'bob' })
  const third = client(c, { endpoint, token: () => 'carol' })
  await b.tasks.put({ ...row('initial'), slug: '0', extra: { n: 0 } })
  await second.flush()
  await first.start()
  await a.tasks.update('a', (r) => ({ ...r, title: 'lost' }))
  await expect(first.flush()).rejects.toThrow('lost answer')
  await a.tasks.update('a', (r) => ({ ...r, title: 'latest' }))
  await second.flush()
  for (let i = 1; i <= 16; i++) {
    await b.tasks.update('a', (r) => ({ ...r, slug: String(i) }))
    await second.flush()
  }
  await third.start()
  await c.tasks.update('a', (r) => ({ ...r, extra: { n: 1 } }))
  await third.flush()
  await first.flush()
  await Promise.all([second.flush(), third.flush()])
  for (const [db, sync] of [
    [a, first],
    [b, second],
    [c, third],
  ] as const) {
    expect(await sync.conflicts()).toEqual([])
    expect(await db.tasks.get('a')).toEqual({ ...row('latest'), slug: '16', extra: { n: 1 } })
  }
})

test('C2 short successful streams back off repeatedly and a five-second stream resets the delay', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  const events = stream(),
    opened: number[] = []
  const sync = client(open(), {
    automatic: true,
    interval: 900000,
    fetch: async (url, init) => {
      if (action(url) !== 'events') return events.fetch(url, init)
      opened.push(Date.now())
      // Bound the old tight loop so this regression cannot starve the test runner.
      if (opened.length <= 3 || opened.length === 5) return new Response(': ready\n\n')
      return events.fetch(url, init)
    },
  })
  await sync.start()
  await vi.advanceTimersByTimeAsync(0)
  expect(opened).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(750 + 1500 + 3000)
  expect(opened.map((t) => t - opened[0])).toEqual([0, 750, 2250, 5250])
  await vi.advanceTimersByTimeAsync(5000)
  events.streams[0].close()
  await vi.advanceTimersByTimeAsync(0)
  expect(opened).toHaveLength(5)
  await vi.advanceTimersByTimeAsync(750)
  expect(opened[5] - opened[4]).toBe(750)
})

test('C3 continuous writes cannot move an earlier sync deadline', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const db = open()
  const log: string[] = []
  let revision = 0
  const sync = client(db, {
    automatic: true,
    events: false,
    fetch: async (url, init) => {
      if (action(url) === 'session') return Response.json({ id: 'alice' })
      if (action(url) === 'push') {
        const [op] = body(init).operations
        log.push(op.value.title)
        return Response.json({ results: [{ id: op.id, remote: change(++revision, op.value) }] })
      }
      return Response.json(revision ? page([change(++revision, row('peer', 'b'))]) : page([]))
    },
  })
  await sync.start()
  // Let IDB finish each commit while virtual time advances in 4 ms steps.
  for (let i = 0; i < 300; i++) {
    await db.tasks.put(row(String(i)))
    await db.metadata('revision')
    await vi.advanceTimersByTimeAsync(4)
  }
  expect(log.length).toBeGreaterThanOrEqual(3)
  expect(await db.tasks.get('b')).toEqual(row('peer', 'b'))
  sync.stop()
})

test('C4 each push yields to pull and automatic typing cannot hold start open', async () => {
  const db = open()
  const actions: string[] = []
  let pushes = 0
  const sync = client(db, {
    automatic: true,
    events: false,
    interval: 60000,
    fetch: async (url, init) => {
      if (action(url) === 'session') return Response.json({ id: 'alice' })
      actions.push(action(url)!)
      if (action(url) === 'push') {
        const [op] = body(init).operations
        pushes++
        if (pushes < 5) await db.tasks.put(row('edit' + pushes))
        await delay(15)
        return Response.json({ results: [{ id: op.id, remote: change(2 * pushes - 1, op.value) }] })
      }
      return Response.json(page([change(2 * pushes, row('theirs', 'b'))]))
    },
  })
  await db.tasks.put(row('first'))
  await sync.start()
  expect(actions).toEqual(['push', 'pull'])
  expect(await db.tasks.get('b')).toEqual(row('theirs', 'b'))
  await wait(() => expect(actions).toEqual(Array(5).fill(['push', 'pull']).flat()))
  await wait(() => expect(sync.getStatus()).toMatchObject({ state: 'ready', pending: 0 }))
})

test('C4 a flush during a push waits for the next full cycle, even for a manual client', async () => {
  const events: string[] = []
  const db = open()
  let following: Promise<void> | undefined
  const sync = client(db, {
    fetch: async (url, init) => {
      events.push(action(url)!)
      if (action(url) === 'session') return Response.json({ id: 'alice' })
      if (action(url) === 'pull') return Response.json(page([]))
      const [op] = body(init).operations
      if (!following) {
        await db.tasks.put(row('next'))
        following = sync.flush()
      }
      return Response.json({ results: [{ id: op.id, remote: change(op.revision + 1, op.value) }] })
    },
  })
  await db.tasks.put(row('start'))
  await sync.flush()
  await following
  expect(events).toEqual(['session', 'push', 'pull', 'session', 'push', 'pull'])
})

test('C5 adoption compares keys read-only, uses range reads per portion and skips writes on restart', async () => {
  const db = open()
  await db.tasks.bulkPut(Array.from({ length: 1001 }, (_, i) => row('local', String(i))))
  const handle = await db.open()
  const tx = vi.spyOn(handle, 'transaction')
  const sizes = new Map<IDBTransaction, number>()
  const rows = vi.spyOn(IDBObjectStore.prototype, 'getAll')
  const keys = vi.spyOn(IDBObjectStore.prototype, 'getAllKeys')
  const put = IDBObjectStore.prototype.put
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    value,
    key,
  ) {
    if (Array.isArray(key) && key[0] === 'pending' && value.revision === undefined) {
      sizes.set(this.transaction, (sizes.get(this.transaction) ?? 0) + 1)
    }
    return put.call(this, value, key)
  })
  const sync = client(db, {
    batchSize: 1001,
    fetch: async (url, init) => {
      if (action(url) === 'session') return Response.json({ id: 'alice' })
      if (action(url) === 'pull') return Response.json(page([]))
      return Response.json({
        results: body(init).operations.map(({ id, ...op }: Operation, i: number) => ({
          id,
          remote: { ...op, revision: i + 1 },
        })),
      })
    },
  })
  const scopes = () =>
    tx.mock.results
      .map((r) => r.value as IDBTransaction)
      .filter((t) => t.objectStoreNames.contains('tasks') && t.objectStoreNames.contains('$quark'))
  await sync.start()
  expect(scopes()[0].mode).toBe('readonly')
  expect([...sizes.values()].reduce((sum, n) => sum + n, 0)).toBe(1001)
  expect(Math.max(...sizes.values())).toBeLessThanOrEqual(500)
  for (const batch of sizes.keys()) {
    const inBatch = (store: unknown) => store instanceof IDBObjectStore && store.transaction === batch
    expect(rows.mock.contexts.filter(inBatch)).toHaveLength(1)
    expect(keys.mock.contexts.filter(inBatch)).toHaveLength(3)
  }
  tx.mockClear()
  await sync.start()
  expect(scopes().map((t) => t.mode)).toEqual(['readonly'])
})

test('C5 adoption rechecks rows claimed or deleted between the scan and the write', async () => {
  const db = open()
  await db.tasks.bulkPut(['a', 'b', 'c', 'd'].map((id) => row('local', id)))
  const getAllKeys = IDBObjectStore.prototype.getAllKeys
  let raced = false
  vi.spyOn(IDBObjectStore.prototype, 'getAllKeys').mockImplementation(function (
    this: IDBObjectStore,
    ...args
  ) {
    const result = getAllKeys.apply(this, args)
    if (this.name === 'tasks' && !raced) {
      raced = true
      // Queue the competing transaction behind the scan, before its result is delivered.
      const tx = this.transaction.db.transaction(['tasks', '$quark'], 'readwrite')
      const store = tx.objectStore('$quark')
      store.put(change(7, row('local')), ['base', 'tasks', 'a'])
      const edit = { id: 'reserved', table: 'tasks', key: 'b', value: row('local', 'b') }
      store.put(edit, ['pending', 'tasks', 'b'])
      store.put({ ...change(8, row('before', 'b')), sent: { ...edit, revision: 8 } }, [
        'base',
        'tasks',
        'b',
      ])
      store.put(
        {
          base: null,
          local: row('local', 'c'),
          remote: change(9, row('other', 'c')),
          fields: ['title'],
        },
        ['conflict', 'tasks', 'c'],
      )
      tx.objectStore('tasks').delete('d')
      // This key falls in the range but was never a candidate in the original scan.
      tx.objectStore('tasks').put(row('inserted later', 'bb'))
    }
    return result
  })
  const sent: Operation[] = []
  const sync = client(db, {
    fetch: async (url, init) => {
      if (action(url) === 'session') return Response.json({ id: 'alice' })
      if (action(url) === 'pull') return Response.json(page([]))
      const { operations } = body(init)
      sent.push(...operations)
      return Response.json({
        results: operations.map(({ id, ...op }: Operation) => ({
          id,
          remote: { ...op, revision: 10 },
        })),
      })
    },
  })
  await sync.start()
  expect(sent).toEqual([{ id: 'reserved', ...change(8, row('local', 'b')) }])
  expect(await sync.conflicts()).toHaveLength(1)
  expect(await db.tasks.has('d')).toBe(false)
  expect(await db.tasks.get('bb')).toEqual(row('inserted later', 'bb'))
})

test('C6 empty pull pages leave a stored cursor alone and still commit advances', async () => {
  const db = open()
  let cursor = 1
  const writes: string[] = []
  db.diagnostics.add((e) => {
    if (e.type === 'commit') writes.push(e.detail)
  })
  const sync = client(db, {
    fetch: mock(({ snapshot }) => {
      writes.length = 0
      if (cursor === 4 && !snapshot) return { expired: true }
      return { changes: [], cursor, more: false }
    }),
  })
  await sync.start()
  expect(await db.metadata('cursor')).toBe(1)
  await sync.flush()
  expect(writes).toEqual([])
  cursor = 4
  await sync.flush()
  expect(await db.metadata('cursor')).toBe(4)
  await sync.flush()
  expect(writes).toEqual([])
})

test('C7 an invalid pre-sync row is reported after valid pushes and pulls, then checked on restart', async () => {
  const endpoint = await serve(),
    db = open(),
    peer = open()
  const other = client(peer, { endpoint })
  await peer.tasks.put(row('theirs', 'd'))
  await other.flush()
  const invalid = { id: 'b', extra: new Date(17) }
  await db.tasks.bulkPut([row('one'), invalid, row('three', 'c')])
  const sync = client(db, { endpoint })
  await expect(sync.start()).rejects.toThrow(/tasks "b".*extra.*Date/)
  expect(sync.getStatus()).toMatchObject({ state: 'error', pending: 0, sent: 2 })
  expect(await db.tasks.get('d')).toEqual(row('theirs', 'd'))
  expect(await db.tasks.get('b')).toEqual(invalid)
  await db.tasks.put(row('new', 'e'))
  await sync.flush()
  await other.flush()
  expect(await peer.tasks.toArray()).toEqual([
    row('one'),
    row('three', 'c'),
    row('theirs', 'd'),
    row('new', 'e'),
  ])
  await expect(sync.start()).rejects.toThrow(/tasks "b".*extra.*Date/)
  await db.tasks.put(row('repaired', 'b'))
  await sync.start()
  await other.flush()
  expect(await peer.tasks.get('b')).toEqual(row('repaired', 'b'))
})

test('C7 pulling the same key cannot overwrite an invalid local row', async () => {
  const endpoint = await serve(),
    db = open(),
    peer = open()
  const other = client(peer, { endpoint })
  await peer.tasks.put(row('theirs'))
  await other.flush()
  const invalid = { id: 'a', extra: new Date(42) }
  await db.tasks.put(invalid)
  const sync = client(db, { endpoint })
  await expect(sync.start()).rejects.toThrow(/tasks "a".*extra.*Date/)
  await peer.tasks.put(row('newer'))
  await other.flush()
  await sync.flush()
  expect(await db.tasks.get('a')).toEqual(invalid)
  await db.tasks.put(row('repaired'))
  await sync.flush()
  expect(await sync.conflicts()).toMatchObject([
    { local: row('repaired'), remote: { value: row('newer') }, fields: ['title'] },
  ])
})

test.each(['local write', 'server hint', 'edit during pull'])(
  'C8 automatic cycles wait only the rest of 250 ms (%s)',
  async (trigger) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const db = open()
    const events = stream()
    const starts: number[] = []
    const sync = client(db, {
      automatic: true,
      fetch: async (url, init) => {
        if (action(url) === 'pull' && starts.length === 1) {
          await vi.advanceTimersByTimeAsync(150)
          if (trigger === 'edit during pull') await db.tasks.put(row('in flight'))
        }
        return events.fetch(url, init)
      },
    })
    let syncing = false
    sync.subscribe(({ state }) => {
      if (!syncing && state === 'syncing') starts.push(Date.now())
      syncing = state === 'syncing'
    })
    await sync.start()
    if (trigger === 'local write') await db.tasks.put(row('local'))
    if (trigger === 'server hint') events.emit('data: change\n\n')
    await db.metadata('revision')
    await vi.advanceTimersByTimeAsync(99)
    expect(starts).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(starts).toEqual([starts[0], starts[0] + 250])
    sync.stop()
  },
)

test('C8 an early timer waits for the deadline, even with a short polling interval', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const sync = client(open(), {
    automatic: true,
    events: false,
    interval: 10,
    fetch: mock(() => page([])),
  })
  const starts: number[] = []
  sync.subscribe(({ state }) => {
    if (state === 'syncing') starts.push(Date.now())
  })
  await sync.start()
  starts.length = 0
  const start = Date.now()
  vi.setSystemTime(start - 1)
  await vi.advanceTimersByTimeAsync(250)
  expect(starts).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(starts[0]).toBe(start + 250)
})

test.each(['writes', 'hints'])('C9 continuous %s respect the growing retry delay', async (trigger) => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const db = open()
  const events = stream()
  const attempts: number[] = []
  const sync = client(db, {
    automatic: true,
    fetch: async (url, init) => {
      if (action(url) === (trigger === 'writes' ? 'session' : 'pull')) {
        attempts.push(Date.now())
        return new Response(null, { status: 500 })
      }
      return events.fetch(url, init)
    },
  })
  await expect(sync.start()).rejects.toThrow('500')
  for (let i = 0; i < 1000; i++) {
    if (trigger === 'writes') await db.tasks.put(row(String(i)))
    else events.emit('data: change\n\n')
    await db.metadata('revision')
    await vi.advanceTimersByTimeAsync(10)
  }
  expect(attempts.length).toBeLessThanOrEqual(8)
  expect(attempts.length).toBeGreaterThanOrEqual(4)
  for (let i = 1; i < attempts.length; i++)
    expect(attempts[i] - attempts[i - 1]).toBeGreaterThanOrEqual(250 * 2 ** (i - 1))
  sync.stop()
})

test.each([true, false])(
  'C8, C9 and C11 recovery events bypass retry backoff (Web Locks %s)',
  async (shared) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    if (shared) locks()
    else vi.stubGlobal('navigator', {})
    const network = new EventTarget()
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
    vi.stubGlobal('addEventListener', network.addEventListener.bind(network))
    vi.stubGlobal('removeEventListener', network.removeEventListener.bind(network))
    vi.stubGlobal('document', doc)
    let fail = false
    const starts: number[] = []
    const sync = client(open(), {
      automatic: true,
      events: false,
      fetch: async (url) => {
        if (action(url) === 'pull') return Response.json(page([]))
        starts.push(Date.now())
        return fail ? new Response(null, { status: 500 }) : Response.json({ id: 'alice' })
      },
    })
    await sync.start()
    await sync.flush()
    await sync.start()
    fail = true
    await expect(sync.flush()).rejects.toThrow('500')
    await expect(sync.start()).rejects.toThrow('500')
    for (const [target, event] of [
      [network, 'online'],
      [doc, 'visibilitychange'],
    ] as const) {
      const retries = sync.getStatus().retries
      const attempted = new Promise<void>((resolve) => {
        sync.subscribe((s) => {
          if (s.retries > retries) resolve()
        })
      })
      target.dispatchEvent(new Event(event))
      await vi.advanceTimersByTimeAsync(0)
      if (shared && target === doc) {
        await vi.advanceTimersByTimeAsync(249)
        expect(starts).toHaveLength(6)
        await vi.advanceTimersByTimeAsync(1)
      }
      await attempted
    }
    expect(starts).toEqual([...Array(6).fill(starts[0]), starts[0] + (shared ? 250 : 0)])
  },
)

for (const automatic of [true, false]) {
  test.each(['500', 'lost answer', 'reload', 'start', 'restart'])(
    'C10 explicit sync acknowledges the latest pre-call edit (%s, automatic=' + automatic + ')',
    async (scenario) => {
      const endpoint = await serve()
      let db = open()
      let fail = true
      const config = {
        endpoint,
        automatic,
        events: false,
        fetch: async (url, init) => {
          if (fail && action(url) === 'push') {
            fail = false
            if (scenario === '500') return new Response(null, { status: 500 })
            await fetch(url, init)
            throw Error('lost answer')
          }
          return fetch(url, init)
        },
      } satisfies Partial<Config>
      let sync = client(db, config)
      await sync.start()
      await db.tasks.put(row('one'))
      if (automatic) await wait(() => expect(sync.getStatus().state).toBe('error'))
      else await expect(sync.flush()).rejects.toThrow(scenario === '500' ? '500' : 'lost answer')
      await db.tasks.put(row('two'))
      await db.tasks.bulkPut([row('b', 'b'), row('c', 'c')])
      await db.tasks.put(row('three'))
      if (scenario === 'reload' || scenario === 'restart') {
        sync.dispose()
        db.close()
        db = open(db.name)
        sync = client(db, config)
      }
      if (scenario === 'start' || scenario === 'restart') await sync.start()
      else await sync.flush()
      // A close immediately after resolution must leave nothing for a timer to send.
      sync.stop()
      const peer = open()
      await client(peer, { endpoint }).start()
      expect(await peer.tasks.toArray()).toEqual([row('three'), row('b', 'b'), row('c', 'c')])
      expect(sync.getStatus()).toMatchObject({ pending: 0, conflicts: 0 })
    },
  )
}

test('C10 flush waits through consecutive merges of a pre-call edit', async () => {
  const db = open()
  const attempts: Operation[] = []
  const sync = client(db, {
    automatic: true,
    events: false,
    fetch: async (url, init) => {
      if (action(url) === 'session') return Response.json({ id: 'alice' })
      if (action(url) === 'pull') return Response.json(page([]))
      const [op] = body(init).operations
      attempts.push(op)
      const conflict = attempts.length < 3
      const value = conflict ? { id: 'a', slug: 'peer' + attempts.length } : op.value
      return Response.json({
        results: [{ id: op.id, conflict, remote: change(attempts.length, value) }],
      })
    },
  })
  await sync.start()
  await db.tasks.put(row('local'))
  await sync.flush()
  expect(attempts.map((op) => op.revision)).toEqual([0, 1, 2])
  expect(attempts[2].value).toEqual({ ...row('local'), slug: 'peer2' })
  expect(sync.getStatus()).toMatchObject({ pending: 0, conflicts: 0 })
})

test('C10 flush sends an edit when a pull clears its earlier conflict', async () => {
  const endpoint = await serve()
  const db = open(),
    peer = open()
  const sync = client(db, { endpoint, automatic: true, events: false })
  const other = client(peer, { endpoint })
  await peer.tasks.put(row('base'))
  await other.flush()
  await sync.start()
  await db.tasks.put(row('local'))
  await peer.tasks.put(row('peer'))
  await other.flush()
  await sync.flush()
  expect(await sync.conflicts()).toHaveLength(1)
  await db.tasks.put(row('latest'))
  await peer.tasks.put({ ...row('base'), slug: 'disjoint' })
  await other.flush()
  await sync.flush()
  sync.stop()
  expect(sync.getStatus()).toMatchObject({ pending: 0, conflicts: 0 })
  await other.flush()
  expect(await peer.tasks.get('a')).toEqual({ ...row('latest'), slug: 'disjoint' })
})

test('C11 tabs sharing a database pace automatic cycles together under continuous writes', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  locks()
  const a = open(),
    b = open(a.name)
  const sessions: number[] = []
  let revision = 0,
    pushes = 0,
    pulls = 0
  const config = {
    automatic: true,
    events: false,
    fetch: async (url, init) => {
      if (action(url) === 'session') {
        sessions.push(Date.now())
        return Response.json({ id: 'alice' })
      }
      if (action(url) === 'push') {
        pushes++
        const [op] = body(init).operations
        return Response.json({ results: [{ id: op.id, remote: change(++revision, op.value) }] })
      }
      pulls++
      return Response.json(pushes ? page([change(++revision, row('peer', 'b'))]) : page([]))
    },
  } satisfies Partial<Config>
  const first = client(a, config),
    second = client(b, config)
  await Promise.all([first.start(), second.start()])
  sessions.length = pulls = 0
  for (let i = 0; i < 1250; i++) {
    await a.tasks.put(row(String(i)))
    await a.metadata('revision')
    await vi.advanceTimersByTimeAsync(4)
    if (i === 124) {
      expect(pushes).toBeGreaterThan(0)
      expect(await b.tasks.get('b')).toEqual(row('peer', 'b'))
    }
  }
  expect(sessions.length).toBeLessThanOrEqual(21)
  expect(pushes).toBeGreaterThanOrEqual(15)
  expect(pulls).toBeLessThanOrEqual(21)
})

test('C11 a second tab can flush immediately while its automatic cycle waits for pacing', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  locks()
  const a = open(),
    b = open(a.name)
  const sent: string[] = []
  const config = {
    automatic: true,
    events: false,
    fetch: async (url, init) => {
      if (action(url) === 'session') return Response.json({ id: 'alice' })
      if (action(url) === 'pull') return Response.json(page([]))
      const [op] = body(init).operations
      sent.push(op.value.title)
      return Response.json({ results: [{ id: op.id, remote: change(sent.length, op.value) }] })
    },
  } satisfies Partial<Config>
  const first = client(a, config),
    second = client(b, config)
  await first.start()
  await vi.advanceTimersByTimeAsync(50)
  await second.start()
  const ready = new Promise<void>((resolve) => {
    first.subscribe((s) => {
      if (s.state === 'ready' && s.sent) resolve()
    })
  })
  await a.tasks.put(row('automatic'))
  await a.metadata('revision')
  await vi.advanceTimersByTimeAsync(200)
  await ready
  await vi.advanceTimersByTimeAsync(60)
  await b.tasks.put(row('explicit'))
  const before = Date.now()
  await second.flush()
  expect(Date.now()).toBe(before)
  expect(sent).toEqual(['automatic', 'explicit'])
})

test('C11 a tab becoming visible during a pull still acquires the event stream', async () => {
  locks()
  const doc = Object.assign(new EventTarget(), { visibilityState: 'hidden' })
  vi.stubGlobal('document', doc)
  const events = stream()
  const sync = client(open(), {
    automatic: true,
    fetch: async (url, init) => {
      if (action(url) === 'pull' && doc.visibilityState === 'hidden') {
        doc.visibilityState = 'visible'
        doc.dispatchEvent(new Event('visibilitychange'))
      }
      return events.fetch(url, init)
    },
  })
  await sync.start()
  await wait(() => expect(events.active.size).toBe(1))
  expect(events.count()).toBe(2)
})

async function pacingTabs(visible: number, hidden: number, pullDelay = 0) {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(0)
  locks()
  const name = crypto.randomUUID()
  const requests: { tab: number; time: number; action: string; hidden: boolean }[] = []
  const clock = new AsyncLocalStorage<{ visibilityState: string } | undefined>()
  clean.push(() => clock.disable())
  const timeout = setTimeout
  // Check visibility at wake-up too. The owner may have hidden after arming its timer.
  vi.stubGlobal('setTimeout', (fn: () => void, ms: number) => {
    const doc = clock.getStore()
    function fire() {
      const offset = Date.now() % 5000
      if (doc?.visibilityState === 'hidden' && offset) timeout(fire, 5000 - offset)
      else clock.run(doc, fn)
    }
    return timeout(fire, ms)
  })
  const acknowledgements: { version: number; time: number }[] = []
  let revision = 0
  const tabs = Array.from({ length: visible + hidden }, (_, tab) => {
    const doc = Object.assign(new EventTarget(), {
      visibilityState: tab < visible ? 'visible' : 'hidden',
    })
    vi.stubGlobal('document', doc)
    const db = open(name)
    // A peer notification runs in the receiver's tab, even for an in-process write.
    const observe = db.observe.bind(db)
    vi.spyOn(db, 'observe').mockImplementation((fn, options) =>
      observe((event) => clock.run(doc, fn, event), options),
    )
    const sync = client(db, {
      automatic: true,
      events: false,
      fetch: async (url, init) => {
        const kind = action(url)!
        requests.push({ tab, action: kind, time: Date.now(), hidden: doc.visibilityState === 'hidden' })
        if (kind === 'session') return Response.json({ id: 'alice' })
        if (kind === 'pull') {
          if (pullDelay && revision) await delay(pullDelay)
          return Response.json(page([]))
        }
        const [op] = body(init).operations
        acknowledgements.push({ version: Number(op.value.title), time: Date.now() })
        return Response.json({ results: [{ id: op.id, remote: change(++revision, op.value) }] })
      },
    })
    return {
      db,
      sync,
      hide() {
        doc.visibilityState = 'hidden'
        clock.run(doc, () => doc.dispatchEvent(new Event('visibilitychange')))
      },
      start: () => clock.run(doc, sync.start),
      flush: () => clock.run(doc, sync.flush),
    }
  })
  for (const tab of tabs) await tab.start()
  requests.length = 0
  async function advance(ms: number) {
    for (let i = 0; i < ms; i += 5) {
      await vi.advanceTimersByTimeAsync(Math.min(5, ms - i))
      await tabs[0].db.metadata('revision')
    }
  }
  const latest = () => acknowledgements.at(-1)?.version ?? -1
  return { tabs, advance, requests, acknowledgements, latest }
}

test.each([1, 3, 'handoff'] as const)('C13 visible edits with hidden tabs (%s)', async (count) => {
  const handoff = count === 'handoff'
  const { tabs, advance, requests, acknowledgements, latest } = await pacingTabs(
    handoff ? 2 : 1,
    handoff ? 0 : count,
  )
  const writes: number[] = []
  let writer = tabs[0]
  for (let time = 0; time < 16000; time += 50) {
    const written = Date.now()
    writes.push(written)
    await writer.db.tasks.put(row(String(written)))
    await advance(50)
    if (handoff && time === 350) {
      const owner = requests.find((r) => r.action === 'push')!.tab
      expect(tabs[owner].sync.getStatus().state).toBe('ready')
      tabs[owner].hide()
      writer = tabs[1 - owner]
    }
  }
  const times = requests.filter((r) => r.action === 'push').map((r) => r.time)
  const gaps = [...times, Date.now()].map((t, i) => t - (times[i - 1] ?? 0))
  expect.soft(times.length).toBeGreaterThanOrEqual(55)
  expect.soft(Math.max(...gaps)).toBeLessThanOrEqual(600)
  expect.soft(requests.filter((r) => r.hidden)).toEqual([])
  await advance(350)
  // A newer version also covers earlier edits coalesced into the same push.
  const latencies = writes.map((written) => {
    const ack = acknowledgements.find(({ version }) => version >= written)
    return ack ? ack.time - written : Infinity
  })
  expect(Math.max(...latencies)).toBeLessThanOrEqual(350)
  expect(tabs.every(({ sync }) => !sync.getStatus().pending)).toBe(true)
  expect(latest()).toBe(15950)
})

test('C13 hidden tabs still send an edit within two background wake-ups', async () => {
  const { tabs, requests, advance, latest } = await pacingTabs(0, 3)
  await advance(100)
  await tabs[2].db.tasks.put(row('1'))
  await advance(11000)
  expect(latest()).toBe(1)
  expect(requests.filter((r) => r.action === 'push').map((r) => r.tab)).toEqual([2])
})

test('C13 eight visible tabs share five pushes and pulls per second at most', async () => {
  const { tabs, requests, advance } = await pacingTabs(8, 0)
  for (let time = 0; time < 4000; time += 4) {
    await tabs[0].db.tasks.put(row(String(time)))
    await advance(4)
  }
  for (const kind of ['push', 'pull']) {
    const times = requests.filter((r) => r.action === kind).map((r) => r.time)
    expect(times.length).toBeGreaterThanOrEqual(12)
    for (let i = 5; i < times.length; i++) expect(times[i] - times[i - 5]).toBeGreaterThanOrEqual(1000)
  }
})

test('C13 pending edits leave after the last visible tab goes away', async () => {
  const { tabs, requests, advance, latest } = await pacingTabs(1, 2)
  await tabs[1].db.tasks.put(row('1'))
  await advance(5500)
  expect(latest()).toBe(1)
  expect(requests.filter((r) => r.hidden)).toEqual([])
  await tabs[1].db.tasks.put(row('2'))
  tabs[0].sync.stop()
  await advance(5500)
  expect(latest()).toBe(2)
  expect(requests.filter((r) => r.action === 'push').map((r) => r.tab)).toEqual([0, 1])
})

test('C13 every tab sees the acknowledgement even before the sender finishes pulling', async () => {
  const { tabs, requests, advance } = await pacingTabs(8, 1, 1500)
  const pending = () => tabs.map(({ sync }) => sync.getStatus().pending)
  await tabs[0].db.tasks.put(row('1'))
  await advance(200)
  expect(pending()).toEqual(Array(9).fill(1))
  await advance(1000)
  expect(requests.filter((r) => r.action === 'push')).toHaveLength(1)
  expect(tabs.some(({ sync }) => sync.getStatus().state === 'syncing')).toBe(true)
  expect(pending()).toEqual(Array(9).fill(0))
  await advance(700)
})

test('C13 explicit calls bypass pacing in visible and hidden tabs', async () => {
  const { tabs, advance, latest } = await pacingTabs(1, 1)
  await tabs[0].db.tasks.put(row('0'))
  await advance(400)
  expect(latest()).toBe(0)
  for (const tab of tabs) {
    for (const call of [tab.flush, tab.start]) {
      const next = latest() + 1
      await tab.db.tasks.put(row(String(next)))
      await call()
      expect(latest()).toBe(next)
      expect(Date.now()).toBe(400)
    }
  }
})

test('C12 retry delays use fresh jitter between half and the capped exponential delay', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const random = vi.spyOn(Math, 'random')
  const timer = vi.spyOn(globalThis, 'setTimeout')
  const sync = client(open(), {
    automatic: true,
    fetch: async () => new Response(null, { status: 500 }),
  })
  for (let i = 0; i < 10; i++) {
    const sample = [0, 0.5, 0.9][i % 3]
    random.mockReturnValue(sample)
    if (!i) await expect(sync.start()).rejects.toThrow('500')
    else await expect(sync.flush()).rejects.toThrow('500')
    const nominal = Math.min(60000, 500 * 2 ** i)
    const wait = Number(timer.mock.calls.at(-1)?.[1])
    expect(wait).toBeGreaterThanOrEqual(nominal / 2)
    expect(wait).toBeLessThanOrEqual(nominal)
    expect(wait).toBe(nominal * (0.5 + sample / 2))
  }
})

async function replayServer(maxStorage?: number) {
  const server = createSyncServer({
    file: ':memory:',
    receiptRetentionMs: 0,
    maxStorage,
    authorize: (id) => ({ id, role: 'owner' }),
  })
  clean.push(() => server.close())
  return { endpoint: await server.listen(), compact: () => server.compact('demo') }
}

for (const mode of ['compact', 'quota']) {
  test.each([
    ['edit', 'open', 'done'],
    ['edit', 'done', 'open'],
    ['edit', 'review', 'open'],
    ['create', 'review', null],
    ['delete', null, 'open'],
  ])(
    `${mode} eviction after a lost %s reply keeps both versions (%s vs %s)`,
    async (kind, local, remote) => {
      const server = await replayServer(mode === 'quota' ? 150 : undefined)
      const { endpoint } = server
      const a = open(),
        b = open()
      const first = client(a, { endpoint, fetch: lost(1) })
      const other = client(b, { endpoint, token: () => 'bob' })
      if (kind !== 'create') {
        await b.tasks.put(row('open'))
        await other.flush()
      }
      await first.start()
      if (kind === 'delete') await a.tasks.delete('a')
      else await a.tasks.put(row('review'))
      await expect(first.flush()).rejects.toThrow('lost answer')
      if (local && local !== 'review') await a.tasks.put(row(local))
      await other.flush()
      expect(await b.tasks.get('a')).toEqual(kind === 'delete' ? undefined : row('review'))
      if (remote === null) await b.tasks.delete('a')
      else await b.tasks.put(row(remote))
      await other.flush()
      if (mode === 'compact') server.compact()
      await first.flush()
      await other.flush()
      const conflicts = await first.conflicts()
      const mine = local && row(local)
      const theirs = remote && row(remote)
      expect(conflicts).toMatchObject([
        { local: mine, remote: { value: theirs }, fields: [kind === 'edit' ? 'title' : '$'] },
      ])
      expect(await a.tasks.get('a')).toEqual(mine ?? undefined)
      expect(await b.tasks.get('a')).toEqual(theirs ?? undefined)
      const { alternative, ...conflict } = conflicts[0]
      expect(alternative).toEqual(kind === 'delete' ? null : row('review'))
      const keepLocal = local === 'open'
      await first.resolve(conflict, keepLocal ? 'local' : 'remote')
      await first.flush()
      await other.flush()
      const expected = (keepLocal ? mine : theirs) ?? undefined
      expect(await a.tasks.get('a')).toEqual(expected)
      expect(await b.tasks.get('a')).toEqual(expected)
      expect(await first.stats()).toMatchObject({ pending: 0, conflicts: 0 })
    },
  )
}

test.each([
  'intact',
  'later edit',
  'compacted',
  'cursor fallback',
  'later batch',
  'quota',
  'no room',
  '1.1.0',
])('a lost request merges a colleague’s other field after reload (%s)', async (mode) => {
  // At 300 bytes the last two receipts fit. At 150 even the newest receipt is evicted,
  // but the very next revision cannot contain both our edit and a colleague's change.
  const { endpoint, compact } = await replayServer(
    mode === 'quota' ? 300 : mode === 'no room' ? 150 : undefined,
  )
  const a = open(),
    b = open()
  const other = client(b, { endpoint, token: () => 'bob' })
  await b.tasks.put({ ...row('open'), slug: 'T' })
  await other.flush()
  const pushes: Operation[][] = []
  const network: typeof fetch = async (url, init) => {
    if (action(url) === 'push') {
      if (body(init).operations[0].key === '0') {
        const response = await fetch(url, init)
        compact()
        return response
      }
      pushes.push(body(init).operations)
      if (pushes.length === 1) throw Error('lost request')
    }
    const response = await fetch(url, init)
    if (action(url) === 'session' && mode === 'cursor fallback') {
      const session = await response.json()
      delete session.revision
      return Response.json(session)
    }
    if (mode === '1.1.0') {
      // Legacy sessions and pushes have no receipt-store capability or discard mark.
      if (action(url) === 'session') {
        const { id, role, revision, histories } = await response.json()
        return Response.json({ id, role, revision, histories })
      }
      if (action(url) === 'push') return Response.json({ results: (await response.json()).results })
    }
    return response
  }
  const first = client(a, { endpoint, fetch: network, batchSize: 1 })
  await first.start()
  if (mode === 'compacted') {
    // The session knows a later revision than the device's cursor or this row's base.
    await b.tasks.put(row('unseen', 'b'))
    await other.flush()
  }
  if (mode === 'compacted' || mode === 'cursor fallback') compact()
  // The first batch returns a revision newer than the session, then loses its receipt.
  if (mode === 'later batch') await a.tasks.put(row('earlier batch', '0'))
  await a.tasks.update('a', (r) => ({ ...r, title: 'review' }))
  await expect(first.flush()).rejects.toThrow('lost request')
  first.dispose()
  a.close()
  const copy = open(a.name)
  const retry = client(copy, { endpoint, fetch: network })
  if (mode === 'later edit') await copy.tasks.update('a', (r) => ({ ...r, title: 'blocked' }))
  for (const slug of mode === 'no room' ? ['T3'] : ['T2', 'T3']) {
    await b.tasks.update('a', (r) => ({ ...r, slug }))
    await other.flush()
  }
  await retry.flush()
  await other.flush()
  expect(pushes[1]).toEqual(pushes[0])
  expect(pushes[0]).toEqual([{ id: expect.any(String), ...change(1, { ...row('review'), slug: 'T' }) }])
  const expected = { ...row(mode === 'later edit' ? 'blocked' : 'review'), slug: 'T3' }
  for (const sync of [retry, other])
    expect(await sync.stats()).toMatchObject({ pending: 0, conflicts: 0 })
  for (const db of [copy, b]) expect(await db.tasks.get('a')).toEqual(expected)
})

test('splitting a rejected batch does not turn a first attempt into an ambiguous replay', async () => {
  const { endpoint } = await replayServer(180)
  const a = open(),
    b = open()
  const other = client(b, { endpoint, token: () => 'bob' })
  await b.tasks.put(row('open'))
  await other.flush()
  let split = false
  const first = client(a, {
    endpoint,
    fetch: async (url, init) => {
      if (action(url) === 'push' && !split) {
        split = true
        expect(body(init).operations).toHaveLength(2)
        for (const slug of ['T2', 'T3']) {
          await b.tasks.put({ ...row('open'), slug })
          await other.flush()
        }
        return new Response(null, { status: 413 })
      }
      return fetch(url, init)
    },
  })
  await first.start()
  await a.tasks.bulkPut([row('review'), row('next', 'b')])
  await first.flush()
  await other.flush()
  expect(await first.stats()).toMatchObject({ pending: 0, conflicts: 0 })
  expect(await b.tasks.toArray()).toEqual([{ ...row('review'), slug: 'T3' }, row('next', 'b')])
})

test.each([false, true])(
  'server rollback after a lost reply preserves disputed fields (upgraded: %s)',
  async (upgrade) => {
    const { endpoint } = await replayServer()
    const a = open(),
      b = open()
    let legacy = upgrade
    const loseReply = lost(1)
    const first = client(a, {
      endpoint,
      fetch: async (url, init) => {
        if (legacy) {
          if (action(url) === 'session') return Response.json({ id: 'alice', revision: 1 })
          if (action(url) === 'push') throw Error('lost request')
        }
        return loseReply(url, init)
      },
    })
    const other = client(b, { endpoint, token: () => 'bob' })
    const original = { ...row('T'), extra: { status: 'open' } }
    const sent = { ...row('T'), extra: { status: 'review' }, tags: ['draft'] }
    await b.tasks.put(original)
    await other.flush()
    await first.start()
    await a.tasks.put(sent)
    if (legacy) {
      await expect(first.flush()).rejects.toThrow('lost request')
      legacy = false
    }
    await expect(first.flush()).rejects.toThrow('lost answer')
    first.dispose()
    await other.flush()
    await b.tasks.put(original)
    await other.flush()
    // 1.1.0 cannot see compact receipts. Its stale-base result has only these three fields.
    const retry = client(a, {
      endpoint,
      fetch: async (url, init) => {
        if (action(url) === 'session') return Response.json({ id: 'alice', revision: 3 })
        if (action(url) !== 'push') return fetch(url, init)
        const [{ id }] = body(init).operations
        return Response.json({ results: [{ id, conflict: true, remote: change(3, original) }] })
      },
    })
    await retry.flush()
    expect(await retry.conflicts()).toMatchObject([
      { fields: ['extra.status', 'tags'], local: sent, remote: { value: original } },
    ])
    // A later pull must not silently choose one history on the user's behalf.
    await b.tasks.put({ ...original, title: 'T2' })
    await other.flush()
    await retry.flush()
    expect(await retry.conflicts()).toMatchObject([
      { fields: ['extra.status', 'tags'], local: sent, remote: { value: { title: 'T2' } } },
    ])
  },
)
