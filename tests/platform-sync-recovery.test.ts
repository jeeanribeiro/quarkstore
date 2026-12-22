import { afterEach, expect, test } from 'vitest'
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { database, table } from '../packages/db/src/index'
import { createSync } from '../packages/sync/src/index'
import { createSyncServer, restoreBackup, type ServerOptions } from '../packages/sync/src/server'
import { DatabaseSync } from 'node:sqlite'

type Note = { id: string; title?: string; slug?: string; n?: number }
const schema = table<Note>().primaryKey('id').index('slug', { unique: true })
const cleanup: (() => unknown)[] = []
afterEach(async () => {
  for (const release of cleanup.splice(0).reverse()) await release()
})
async function start(options: Partial<ServerOptions> = {}, port = 0) {
  const server = createSyncServer({
    file: ':memory:',
    authorize: (id) => ({ id, role: id === 'guest' ? 'reader' : 'owner' }),
    ...options,
  })
  const endpoint = await server.listen(port)
  let open = true
  const close = async () => {
    if (open) await server.close()
    open = false
  }
  cleanup.push(close)
  return { ...server, endpoint, port: Number(new URL(endpoint).port), close }
}
function device(endpoint: string, session = (reply: any) => reply, user = 'user') {
  const db = database(crypto.randomUUID(), { version: 1, tables: { notes: schema } })
  const traffic = { requests: 0, pushed: [] as number[], loseReply: false }
  const sync = createSync(db, {
    endpoint,
    workspace: 'demo',
    token: () => user,
    tables: ['notes'],
    automatic: false,
    fetch: async (url, init) => {
      // A client that makes no progress would otherwise repeat the same push forever.
      if (++traffic.requests > 150) throw Error('Too many requests')
      const action = new URL(String(url)).searchParams.get('action')
      if (action === 'push') traffic.pushed.push(Buffer.byteLength(String(init!.body)))
      const response = await fetch(url, init)
      if (action === 'push' && traffic.loseReply) {
        traffic.loseReply = false
        throw Error('lost answer')
      }
      return action === 'session' ? Response.json(session(await response.json())) : response
    },
  })
  cleanup.push(() => {
    sync.dispose()
    db.close()
  })
  return { db, sync, notes: db.notes, traffic }
}
type Device = ReturnType<typeof device>
const all = (d: Device) => d.notes.toArray()
async function settle(...devices: Device[]) {
  for (let round = 0; round < 2; round++) for (const d of devices) await d.sync.flush()
}
function files() {
  const dir = mkdtempSync(join(tmpdir(), 'quark-recovery-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  return (name: string) => join(dir, name)
}

async function clash() {
  const { endpoint } = await start()
  const a = device(endpoint),
    b = device(endpoint)
  await a.notes.put({ id: 'a', title: 'draft' })
  await settle(a, b)
  await a.notes.put({ id: 'a', title: 'from a' })
  await b.notes.put({ id: 'a', title: 'from b' })
  await b.sync.flush()
  await a.sync.flush()
  return { a, b, conflict: (await a.sync.conflicts())[0] }
}
test('an edit leaves its conflict open and out of the queue until it is resolved', async () => {
  const { a, b, conflict } = await clash()
  expect(conflict.fields).toEqual(['title'])
  await a.notes.update('a', (row) => ({ ...row, n: 1 }))
  await settle(a, b)
  const [later] = await a.sync.conflicts()
  expect(later).toEqual({ ...conflict, local: { id: 'a', title: 'from a', n: 1 } })
  expect(await a.sync.stats()).toMatchObject({ pending: 0, conflicts: 1 })
  expect(await b.notes.get('a')).toEqual({ id: 'a', title: 'from b' })
  // The first copy predates the edit. Resolving it would drop the edit without a word.
  await expect(a.sync.resolve(conflict, 'local')).rejects.toThrow('Stale')
  await a.sync.resolve(later, { ...later.remote.value, n: 1 })
  await settle(a, b)
  for (const d of [a, b]) expect(await all(d)).toEqual([{ id: 'a', title: 'from b', n: 1 }])
  expect(await a.sync.conflicts()).toEqual([])
})
test('an open conflict follows the last edit of a transaction, agreement and deletion', async () => {
  const { a, b } = await clash()
  await a.db.transaction(['notes'], (tx) => {
    tx.notes.put({ id: 'a', title: 'from b' })
    tx.notes.put({ id: 'a', title: 'second' })
  })
  expect(await a.sync.conflicts()).toMatchObject([{ fields: ['title'], local: { title: 'second' } }])
  // Matching the other version by hand is not an answer either. It waits for resolve().
  await a.notes.put({ id: 'a', title: 'from b' })
  expect(await a.sync.conflicts()).toMatchObject([{ fields: ['title'], local: { title: 'from b' } }])
  await a.notes.delete('a')
  const [deleted] = await a.sync.conflicts()
  expect(deleted).toMatchObject({ fields: ['$'], local: null })
  await settle(a, b)
  expect(await all(b)).toHaveLength(1)
  await a.sync.resolve(deleted, 'local')
  await settle(a, b)
  for (const d of [a, b]) expect(await all(d)).toEqual([])
})

test('two rows with the same unique value become conflicts and let other rows through', async () => {
  const { endpoint } = await start()
  const a = device(endpoint),
    b = device(endpoint)
  await a.notes.put({ id: 'a', slug: 'same' })
  await b.notes.bulkPut([
    { id: 'b', slug: 'same' },
    { id: 'z', slug: 'other' },
  ])
  await settle(a, b)
  const [onA] = await a.sync.conflicts(),
    [onB] = await b.sync.conflicts()
  expect(onA).toMatchObject({ local: null, fields: ['slug'], remote: { key: 'b' } })
  expect(onB).toMatchObject({ local: null, fields: ['slug'], remote: { key: 'a' } })
  expect(await all(a)).toEqual([
    { id: 'a', slug: 'same' },
    { id: 'z', slug: 'other' },
  ])
  // Accepting it unchanged still breaks the constraint, so the conflict stays.
  await expect(a.sync.resolve(onA, 'remote')).rejects.toMatchObject({ name: 'ConstraintError' })
  await a.sync.resolve(onA, { id: 'b', slug: 'renamed' })
  await settle(a, b)
  await b.sync.resolve(onB, 'remote')
  await settle(a, b)
  for (const d of [a, b]) {
    expect(await all(d)).toEqual([
      { id: 'a', slug: 'same' },
      { id: 'b', slug: 'renamed' },
      { id: 'z', slug: 'other' },
    ])
    expect(await d.sync.stats()).toMatchObject({ pending: 0, conflicts: 0 })
  }
})
test('a remote edit that breaks a unique index keeps the local row and clears once it is fixed', async () => {
  const { endpoint } = await start()
  const a = device(endpoint),
    b = device(endpoint)
  await a.notes.bulkPut([
    { id: 'a', slug: 'one' },
    { id: 'b', slug: 'two' },
  ])
  await settle(a, b)
  await a.notes.put({ id: 'a', slug: 'free' })
  await b.notes.put({ id: 'b', slug: 'free' })
  await b.notes.update('a', (row) => ({ ...row, n: 1 }))
  await settle(a, b)
  expect(await b.notes.get('a')).toEqual({ id: 'a', slug: 'one', n: 1 })
  expect(await b.sync.conflicts()).toMatchObject([
    { fields: ['slug'], local: { slug: 'one', n: 1 }, remote: { value: { slug: 'free' } } },
  ])
  // The edit waits with its conflict instead of going out on its own.
  expect(await a.notes.get('a')).toEqual({ id: 'a', slug: 'free' })
  await a.notes.put({ id: 'a', slug: 'three' })
  await settle(a, b)
  expect(await b.notes.get('a')).toEqual({ id: 'a', slug: 'three', n: 1 })
  expect(await b.sync.conflicts()).toEqual([])
})

test('keeping the local version of a clash keeps a row that has no edit of its own', async () => {
  const { endpoint } = await start()
  const a = device(endpoint),
    b = device(endpoint)
  await a.notes.bulkPut([
    { id: 'a', slug: 'one' },
    { id: 'b', slug: 'two' },
  ])
  await settle(a, b)
  await b.notes.put({ id: 'b', slug: 'free' })
  await a.notes.put({ id: 'a', slug: 'free' })
  await a.sync.flush()
  await b.sync.flush()
  const [conflict] = await b.sync.conflicts()
  expect(conflict).toMatchObject({ local: { id: 'a', slug: 'one' }, remote: { key: 'a' } })
  await b.sync.resolve(conflict, 'local')
  await settle(b)
  for (const id of ['a', 'b']) expect(await b.notes.has(id)).toBe(true)
  expect(await b.notes.get('a')).toEqual({ id: 'a', slug: 'one' })
})

// A writer that does not use this library can store a document under a key the document contradicts.
async function stray(endpoint: string, key: string, value: Note, revision = 0) {
  const response = await fetch(endpoint + '/v1?workspace=demo&action=push', {
    method: 'POST',
    headers: { authorization: 'Bearer integration', 'content-type': 'application/json' },
    body: JSON.stringify({
      operations: [{ id: crypto.randomUUID(), table: 'notes', key, value, revision }],
    }),
  })
  expect(response.status).toBe(200)
  const [result] = (await response.json()).results
  return result as { conflict?: boolean; remote: { revision: number } }
}
test('a document that names another key becomes a conflict on every device and other rows keep syncing', async () => {
  const { endpoint } = await start()
  const a = device(endpoint),
    b = device(endpoint)
  await a.notes.put({ id: 'a', title: 'kept' })
  await settle(a, b)
  expect((await stray(endpoint, 'p', { id: 'a', title: 'stray' })).conflict).toBeUndefined()
  await a.notes.put({ id: 'z', title: 'later' })
  await settle(a, b)
  const late = device(endpoint)
  await late.sync.start()
  for (const d of [a, b, late]) {
    // Row a keeps its own document. Nothing is stored under the stray key either.
    expect(await all(d)).toEqual([
      { id: 'a', title: 'kept' },
      { id: 'z', title: 'later' },
    ])
    expect(await d.sync.conflicts()).toMatchObject([
      { local: null, fields: ['id'], remote: { key: 'p', value: { id: 'a', title: 'stray' } } },
    ])
    expect(d.sync.getStatus()).toMatchObject({ state: 'ready', pending: 0, conflicts: 1 })
  }
  const [conflict] = await a.sync.conflicts()
  await expect(a.sync.resolve(conflict, 'remote')).rejects.toThrow('Primary key mismatch')
  await a.sync.resolve(conflict, { id: 'p', title: 'repaired' })
  await settle(a, b, late)
  for (const d of [a, b, late]) {
    expect(await all(d)).toEqual([
      { id: 'a', title: 'kept' },
      { id: 'p', title: 'repaired' },
      { id: 'z', title: 'later' },
    ])
    expect(await d.sync.stats()).toMatchObject({ pending: 0, conflicts: 0 })
  }
})
test('choosing the local side of such a conflict removes the stray document for everyone', async () => {
  const { endpoint } = await start()
  const a = device(endpoint),
    b = device(endpoint)
  await stray(endpoint, 'p', { id: 'elsewhere' })
  await settle(a, b)
  const [conflict] = await a.sync.conflicts()
  expect(conflict).toMatchObject({ base: null, local: null, fields: ['id'] })
  await a.sync.resolve(conflict, 'local')
  await settle(a, b)
  for (const d of [a, b]) {
    expect(await all(d)).toEqual([])
    expect(await d.sync.stats()).toMatchObject({ pending: 0, conflicts: 0 })
  }
  const late = device(endpoint)
  await late.sync.start()
  expect(await late.sync.stats()).toMatchObject({ pending: 0, conflicts: 0 })
})
test('an edit never adopts the key of a stray document, even when every other field merges', async () => {
  const { endpoint } = await start()
  const a = device(endpoint),
    b = device(endpoint)
  await a.notes.put({ id: 'p', title: 'shared', n: 1 })
  await settle(a, b)
  const { remote } = await stray(endpoint, 'p', { id: 'p' }, 99)
  await stray(endpoint, 'p', { id: 'moved', title: 'shared', n: 1 }, remote.revision)
  // Only n changed here and only the key changed there, so the fields alone would merge.
  await a.notes.put({ id: 'p', title: 'shared', n: 2 })
  await a.sync.flush()
  expect(await all(a)).toEqual([{ id: 'p', title: 'shared', n: 2 }])
  const [conflict] = await a.sync.conflicts()
  expect(conflict).toMatchObject({
    local: { id: 'p', title: 'shared', n: 2 },
    remote: { key: 'p', value: { id: 'moved' } },
    fields: ['id'],
  })
  expect(await a.sync.stats()).toMatchObject({ state: 'ready', pending: 0, conflicts: 1 })
  // A device without an edit keeps the last good version beside the conflict.
  await b.sync.flush()
  expect(await all(b)).toEqual([{ id: 'p', title: 'shared', n: 1 }])
  expect(await b.sync.conflicts()).toMatchObject([
    { local: { id: 'p', title: 'shared', n: 1 }, fields: ['id'] },
  ])
  await a.sync.resolve(conflict, 'local')
  await settle(a, b)
  for (const d of [a, b]) {
    expect(await all(d)).toEqual([{ id: 'p', title: 'shared', n: 2 }])
    expect(await d.sync.stats()).toMatchObject({ pending: 0, conflicts: 0 })
  }
})
test('a new row that meets a stray document under its key waits as a conflict', async () => {
  const { endpoint } = await start()
  const a = device(endpoint),
    b = device(endpoint)
  await stray(endpoint, 'p', { id: 'elsewhere', title: 'stray' })
  await a.notes.put({ id: 'p', title: 'mine' })
  await a.sync.flush()
  const [conflict] = await a.sync.conflicts()
  expect(conflict).toMatchObject({
    local: { id: 'p', title: 'mine' },
    remote: { value: { id: 'elsewhere', title: 'stray' } },
    fields: ['id', 'title'],
  })
  expect(await all(a)).toEqual([{ id: 'p', title: 'mine' }])
  await a.sync.resolve(conflict, 'local')
  await settle(a, b)
  expect(await all(b)).toEqual([{ id: 'p', title: 'mine' }])
  expect(await b.sync.conflicts()).toEqual([])
})

test('large documents are split across requests at the default limits', async () => {
  const { endpoint } = await start()
  const a = device(endpoint),
    b = device(endpoint)
  const rows = Array.from({ length: 32 }, (_, i) => ({ id: 'n' + i, title: 'é'.repeat(35000) }))
  await a.notes.bulkPut([...rows, { id: 'small' }])
  await a.sync.flush()
  expect(await a.sync.stats()).toMatchObject({ state: 'ready', pending: 0 })
  // Small enough for a proxy that accepts 1 MiB, counted in bytes rather than characters.
  expect(a.traffic.pushed.length).toBeGreaterThan(1)
  expect(Math.max(...a.traffic.pushed)).toBeLessThan(2 ** 20)
  await b.sync.flush()
  expect(await b.notes.count()).toBe(33)
})
test('a stricter limit splits further, and one oversized document cannot hold back the rest', async () => {
  const { endpoint } = await start({ maxRequest: 100000 })
  const a = device(endpoint),
    b = device(endpoint)
  await b.notes.put({ id: 'from b' })
  await b.sync.flush()
  const rows = Array.from({ length: 8 }, (_, i) => ({ id: 'n' + i, title: 'x'.repeat(30000) }))
  await a.notes.bulkPut([...rows, { id: 'm', title: 'x'.repeat(150000) }, { id: 'z' }])
  await expect(a.sync.flush()).rejects.toMatchObject({ status: 413 })
  expect(await a.sync.stats()).toMatchObject({ state: 'error', pending: 1 })
  expect(await a.notes.has('from b')).toBe(true)
  await b.sync.flush()
  expect(await b.notes.count()).toBe(10)
  // Shortening the document clears the queue.
  await a.notes.put({ id: 'm', title: 'short' })
  await settle(a, b)
  expect(await b.notes.get('m')).toEqual({ id: 'm', title: 'short' })
  expect(a.sync.getStatus()).toMatchObject({ state: 'ready', pending: 0 })
})

test('a smaller replacement can clear a quota refusal without increasing storage', async () => {
  const { endpoint } = await start({ maxStorage: 512 })
  const a = device(endpoint)
  await a.notes.put({ id: 'a', title: 'x'.repeat(1024) })
  await expect(a.sync.flush()).rejects.toMatchObject({ status: 507 })
  await a.notes.put({ id: 'a', title: 'fits' })
  await a.sync.flush()
  expect(await a.sync.stats()).toMatchObject({ state: 'ready', pending: 0 })
})

test('a quota refusal lets smaller edits and pulls through, including a corrected retry', async () => {
  const { endpoint } = await start({ maxStorage: 512 })
  const a = device(endpoint),
    b = device(endpoint)
  await b.notes.put({ id: 'peer' })
  await b.sync.flush()
  await a.notes.bulkPut([{ id: 'a', title: 'x'.repeat(1024) }, { id: 'z' }])
  await expect(a.sync.flush()).rejects.toMatchObject({ status: 507 })
  expect(await a.sync.stats()).toMatchObject({ state: 'error', pending: 1 })
  expect(await a.notes.has('peer')).toBe(true)
  await b.sync.flush()
  expect(await all(b)).toEqual([{ id: 'peer' }, { id: 'z' }])

  await a.notes.put({ id: 'a', title: 'fits' })
  await settle(a, b)
  expect(await b.notes.get('a')).toEqual({ id: 'a', title: 'fits' })
  expect(await a.sync.stats()).toMatchObject({ state: 'ready', pending: 0, conflicts: 0 })
})

async function rewind(restore = restoreBackup, session?: (reply: any) => any) {
  const path = files()
  const first = await start({ file: path('live.sqlite') })
  const a = device(first.endpoint, session),
    b = device(first.endpoint, session)
  await a.notes.bulkPut([{ id: 'kept' }, { id: 'edited', title: 'old' }, { id: 'removed' }])
  await settle(a, b)
  first.backup(path('backup.sqlite'))
  // The backup does not contain any of these.
  await a.notes.put({ id: 'edited', title: 'new' })
  await a.notes.put({ id: 'added' })
  await a.notes.delete('removed')
  await settle(a, b)
  await first.close()
  restore(path('backup.sqlite'), path('restored.sqlite'))
  const second = await start({ file: path('restored.sqlite') }, first.port)
  for (const d of [a, b]) d.traffic.requests = 0
  return { a, b, server: second, path }
}
const recovered = [{ id: 'added' }, { id: 'edited', title: 'new' }, { id: 'kept' }]
test('a restored server can reuse the first attempt’s revision even when the row survived', async () => {
  const path = files()
  const first = await start({ file: path('live.sqlite') })
  const a = device(first.endpoint)
  await a.notes.put({ id: 'a', title: 'open' })
  await a.sync.flush()
  first.backup(path('backup.sqlite'))
  await a.notes.put({ id: 'b', title: 'after backup' })
  await a.sync.flush()
  await a.notes.bulkPut([
    { id: 'a', title: 'review' },
    { id: 'b', title: 'latest' },
  ])
  a.traffic.loseReply = true
  await expect(a.sync.flush()).rejects.toThrow('lost answer')
  await first.close()

  restoreBackup(path('backup.sqlite'), path('restored.sqlite'))
  const second = await start({ file: path('restored.sqlite'), receiptRetentionMs: 0 }, first.port)
  a.traffic.loseReply = true
  await expect(a.sync.flush()).rejects.toThrow('lost answer')
  // The old session saw revision 2. Now that number belongs to the replay of a.
  for (const id of ['a', 'b'])
    expect(await a.db.metadata(['base', 'notes', id])).toMatchObject({ sentAt: { revision: 1 } })
  second.compact('demo')
  const b = device(second.endpoint)
  await b.sync.flush()
  expect(await b.notes.get('a')).toEqual({ id: 'a', title: 'review' })
  await b.notes.put({ id: 'a', title: 'open' })
  await settle(b, a)
  expect(await a.sync.conflicts()).toMatchObject([
    { fields: ['title'], local: { title: 'review' }, remote: { value: { title: 'open' } } },
  ])
  expect(await b.notes.get('b')).toEqual({ id: 'b', title: 'latest' })
})

test('devices return what a restored server lost and receive what it gained', async () => {
  const { a, b, server } = await rewind()
  // New rows reuse the revision numbers that the devices have already seen.
  const c = device(server.endpoint)
  await c.notes.put({ id: 'other' })
  await settle(c)
  // An offline edit on top of a lost revision.
  await b.notes.update('added', (row) => ({ ...row, n: 1 }))
  await settle(a, b, c)
  const expected = [{ id: 'added', n: 1 }, ...recovered.slice(1), { id: 'other' }]
  for (const d of [a, b, c]) {
    expect(await all(d)).toEqual(expected)
    expect(await d.sync.stats()).toMatchObject({ state: 'ready', pending: 0, conflicts: 0 })
    expect(d.traffic.requests).toBeLessThan(20)
  }
  // The next cycle has nothing left to repair.
  const before = a.traffic.pushed.length
  await a.sync.flush()
  expect(a.traffic.pushed).toHaveLength(before)
})
test('a restored server without space for new rows still takes back an edit it lost', async () => {
  const path = files()
  const first = await start({ file: path('live.sqlite') })
  const a = device(first.endpoint)
  await a.notes.put({ id: 'z', title: 'x'.repeat(100) })
  await a.sync.flush()
  first.backup(path('backup.sqlite'))
  await a.notes.put({ id: 'z', title: 'y'.repeat(100) })
  await a.sync.flush()
  await first.close()

  restoreBackup(path('backup.sqlite'), path('restored.sqlite'))
  // The older version of z takes 161 bytes. No new row fits in the rest.
  const second = await start({ file: path('restored.sqlite'), maxStorage: 200 }, first.port)
  await a.notes.put({ id: 'a' })
  // The first cycle finds out which version of z the server has.
  for (let i = 0; i < 2; i++) await expect(a.sync.flush()).rejects.toMatchObject({ status: 507 })
  const b = device(second.endpoint)
  await b.sync.flush()
  expect(await all(b)).toEqual([{ id: 'z', title: 'y'.repeat(100) }])
  expect(await a.sync.stats()).toMatchObject({ pending: 1, conflicts: 0 })
})
test('a change made after the restore is never overwritten by a device that missed it', async () => {
  const { a, server } = await rewind()
  const c = device(server.endpoint)
  await c.sync.flush()
  await c.notes.put({ id: 'edited', title: 'after restore' })
  await settle(c, a)
  expect(await a.sync.conflicts()).toMatchObject([
    { fields: ['title'], local: { title: 'new' }, remote: { value: { title: 'after restore' } } },
  ])
  await c.sync.flush()
  expect(await c.notes.get('edited')).toEqual({ id: 'edited', title: 'after restore' })
})
test('a reader follows a restored server without sending anything', async () => {
  const path = files()
  const first = await start({ file: path('live.sqlite') })
  const a = device(first.endpoint),
    guest = device(first.endpoint, undefined, 'guest')
  first.backup(path('backup.sqlite'))
  await a.notes.put({ id: 'added', title: 'lost' })
  await settle(a, guest)
  await first.close()
  restoreBackup(path('backup.sqlite'), path('restored.sqlite'))
  await start({ file: path('restored.sqlite') }, first.port)
  await guest.sync.flush()
  expect(guest.sync.getStatus()).toMatchObject({ state: 'ready', pending: 0 })
  await a.notes.put({ id: 'added', title: 'returned' })
  await settle(a, guest)
  expect(guest.traffic.pushed).toEqual([])
  expect(await all(guest)).toEqual([{ id: 'added', title: 'returned' }])
})
test('a row whose attachment was lost waits for a new upload without holding back others', async () => {
  const path = files()
  const first = await start({ file: path('live.sqlite') })
  const a = device(first.endpoint),
    bytes = new Uint8Array([1, 2, 3])
  first.backup(path('backup.sqlite'))
  const file = await a.sync.upload(bytes)
  await a.notes.bulkPut([{ id: 'a' }, { id: 'photo', file } as Note, { id: 'z' }])
  await a.sync.flush()
  await first.close()
  restoreBackup(path('backup.sqlite'), path('restored.sqlite'))
  const second = await start({ file: path('restored.sqlite') }, first.port),
    b = device(second.endpoint)
  await expect(a.sync.flush()).rejects.toMatchObject({ status: 409 })
  await b.sync.flush()
  expect((await all(b)).map((row) => row.id)).toEqual(['a', 'z'])
  await a.sync.upload(bytes)
  await settle(a, b)
  expect(a.sync.getStatus()).toMatchObject({ state: 'ready', pending: 0 })
  expect(await b.notes.count()).toBe(3)
})
test('a backup from before this check still tells devices where the histories part', async () => {
  // Earlier servers and clients did not record a history.
  const strip = (file: string) => {
    const db = new DatabaseSync(file)
    db.exec('DROP TABLE histories')
    db.close()
  }
  let current = false
  const { a, b } = await rewind(
    (source, destination) => {
      strip(source)
      restoreBackup(source, destination)
      current = true
    },
    (reply) => (current ? reply : { id: reply.id }),
  )
  await settle(a, b)
  for (const d of [a, b]) {
    expect(await all(d)).toEqual(recovered)
    expect(await d.sync.stats()).toMatchObject({ pending: 0, conflicts: 0 })
  }
})
test('a snapshot of a restored server does not settle an open conflict', async () => {
  const path = files()
  const first = await start({ file: path('live.sqlite') })
  const a = device(first.endpoint),
    b = device(first.endpoint)
  await a.notes.bulkPut([{ id: 'a', title: 'draft' }, { id: 'b' }])
  await a.sync.flush()
  first.compact('demo')
  first.backup(path('backup.sqlite'))
  await b.sync.flush()
  await b.notes.put({ id: 'a', title: 'from b' })
  await b.sync.flush()
  await a.notes.put({ id: 'a', title: 'from a' })
  await a.sync.flush()
  // This device asks for a full snapshot, which contains the version from before the conflict.
  await a.db.run(
    [],
    [
      (tx, next) => {
        tx.objectStore('$quark').put(0, 'cursor')
        next()
      },
    ],
  )
  await first.close()
  restoreBackup(path('backup.sqlite'), path('restored.sqlite'))
  await start({ file: path('restored.sqlite') }, first.port)
  await a.sync.flush()
  expect(await a.sync.conflicts()).toMatchObject([
    { local: { title: 'from a' }, remote: { value: { title: 'from b' } } },
  ])
  expect(await a.notes.get('a')).toEqual({ id: 'a', title: 'from a' })
})
test('a conflict survives a restore, and accepting its lost remote version sends it again', async () => {
  const path = files()
  const first = await start({ file: path('live.sqlite') })
  const a = device(first.endpoint),
    b = device(first.endpoint)
  await a.notes.put({ id: 'a', title: 'draft' })
  await settle(a, b)
  first.backup(path('backup.sqlite'))
  await b.notes.put({ id: 'a', title: 'from b' })
  await b.sync.flush()
  await a.notes.put({ id: 'a', title: 'from a' })
  await a.sync.flush()
  await first.close()
  restoreBackup(path('backup.sqlite'), path('restored.sqlite'))
  const second = await start({ file: path('restored.sqlite') }, first.port)
  await a.sync.flush()
  const [conflict] = await a.sync.conflicts()
  expect(conflict).toMatchObject({ local: { title: 'from a' }, remote: { value: { title: 'from b' } } })
  await a.sync.resolve(conflict, 'remote')
  await a.sync.flush()
  const c = device(second.endpoint)
  await c.sync.flush()
  expect(await all(c)).toEqual([{ id: 'a', title: 'from b' }])
})
test('a second restore still finds the history that each device shares', async () => {
  const { a, b, server, path } = await rewind()
  await a.sync.flush()
  server.backup(path('second.sqlite'))
  await a.notes.put({ id: 'late' })
  await a.sync.flush()
  await server.close()
  restoreBackup(path('second.sqlite'), path('again.sqlite'))
  const third = await start({ file: path('again.sqlite') }, server.port)
  // One device saw both restores, the other none of them.
  await settle(a, b)
  const c = device(third.endpoint)
  await c.sync.flush()
  for (const d of [a, b, c]) {
    expect(await all(d)).toEqual([...recovered, { id: 'late' }])
    expect(await d.sync.stats()).toMatchObject({ pending: 0, conflicts: 0 })
  }
})
test('a plain copy of an older database file is noticed while devices are ahead of it', async () => {
  const { a, b, server } = await rewind(copyFileSync)
  await settle(a, b)
  const c = device(server.endpoint)
  await c.sync.flush()
  expect((await all(c)).map((row) => row.id)).toEqual(expect.arrayContaining(['added', 'kept']))
  // A raw file copy offers no reliable common ancestor for the edit or deletion.
  expect(await a.sync.conflicts()).toMatchObject([
    { remote: { key: 'edited' } },
    { local: null, fields: ['$'], remote: { key: 'removed' } },
  ])
  expect(await a.notes.has('removed')).toBe(false)
  expect(await a.notes.get('edited')).toEqual({ id: 'edited', title: 'new' })
})
test('an edit still goes through when the server cannot report its history', async () => {
  const { a, server } = await rewind(restoreBackup, ({ id }) => ({ id }))
  await a.notes.put({ id: 'edited', title: 'newest' })
  await a.sync.flush()
  expect(a.sync.getStatus()).toMatchObject({ state: 'ready', pending: 0, conflicts: 0 })
  const c = device(server.endpoint)
  await c.sync.flush()
  expect(await c.notes.get('edited')).toEqual({ id: 'edited', title: 'newest' })
})
test('a server that reports a conflict at the same revision is rejected instead of retried', async () => {
  const db = database(crypto.randomUUID(), { version: 1, tables: { notes: schema } })
  let pushes = 0
  const sync = createSync(db, {
    endpoint: 'http://localhost',
    workspace: 'demo',
    token: () => 'user',
    tables: ['notes'],
    automatic: false,
    fetch: async (url, init) => {
      if (!String(url).includes('action=push')) return Response.json({ id: 'user' })
      if (++pushes > 5) throw Error('Too many requests')
      const { operations } = JSON.parse(String(init!.body))
      return Response.json({
        results: operations.map(({ id, ...remote }: any) => ({ id, conflict: true, remote })),
      })
    },
  })
  cleanup.push(() => {
    sync.dispose()
    db.close()
  })
  await db.notes.put({ id: 'a' })
  await expect(sync.flush()).rejects.toThrow('Invalid receipt')
})

test.each(['before restore', 'after restore'])(
  'a stale conflict cannot resolve a reused revision with title %s',
  async (title) => {
    const path = files()
    const first = await start({ file: path('live.sqlite') })
    const a = device(first.endpoint),
      b = device(first.endpoint)
    await a.notes.put({ id: 'x', title: 'base' })
    await settle(a, b)
    first.backup(path('backup.sqlite'))
    await b.notes.put({ id: 'x', title: 'before restore' })
    await b.sync.flush()
    await a.notes.put({ id: 'x', title: 'mine' })
    await a.sync.flush()
    const old = (await a.sync.conflicts())[0]
    await first.close()
    restoreBackup(path('backup.sqlite'), path('restored.sqlite'))
    const second = await start({ file: path('restored.sqlite') }, first.port)
    const c = device(second.endpoint)
    await c.sync.flush()
    await c.notes.put({ id: 'x', title })
    await c.sync.flush()
    await a.sync.flush()
    const current = (await a.sync.conflicts())[0]
    expect(current.remote.revision).toBe(old.remote.revision)
    expect(current.history).not.toBe(old.history)
    expect(current.remote.value?.title).toBe(title)
    await expect(a.sync.resolve(old, 'remote')).rejects.toThrow('Stale conflict')
    await a.sync.resolve(current, 'remote')
    await settle(a, c)
    expect(await all(a)).toEqual(await all(c))
  },
)
test('deletion after backup must conflict with a post-restore edit on the same key', async () => {
  const { a, server } = await rewind()
  const c = device(server.endpoint)
  await c.sync.flush()
  await c.notes.put({ id: 'removed', title: 'edited on restored server' })
  await c.sync.flush()
  expect(await a.notes.get('removed')).toBeUndefined()
  await settle(a, c)
  const conflicts = await a.sync.conflicts()
  expect(conflicts).toContainEqual(
    expect.objectContaining({ local: null, remote: expect.objectContaining({ key: 'removed' }) }),
  )
  expect(await a.notes.has('removed')).toBe(false)
  await a.sync.resolve(conflicts[0], 'local')
  await settle(a, c)
  expect(await c.notes.has('removed')).toBe(false)
})
test('remote deletion after restore must conflict with an earlier edit on the same key', async () => {
  const { a, server } = await rewind()
  const c = device(server.endpoint)
  await c.sync.flush()
  await c.notes.delete('edited')
  await c.sync.flush()
  await settle(a, c)
  const conflicts = await a.sync.conflicts()
  expect(conflicts).toContainEqual(
    expect.objectContaining({ remote: expect.objectContaining({ key: 'edited', value: null }) }),
  )
  await a.sync.resolve(conflicts[0], 'remote')
  await settle(a, c)
  expect(await a.notes.has('edited')).toBe(false)
  expect(await c.notes.has('edited')).toBe(false)
})
test('a restore between session and push or pull rejects stale work without consuming it', async () => {
  const { server } = await rewind()
  const client = device(server.endpoint, (session) => ({
    ...session,
    histories: session.histories.slice(0, -1),
  }))
  await expect(client.sync.flush()).rejects.toMatchObject({ status: 412 })
  await client.notes.put({ id: 'offline' })
  await expect(client.sync.flush()).rejects.toMatchObject({ status: 412 })
  expect((await client.sync.stats()).pending).toBe(1)
  const next = device(server.endpoint)
  await next.sync.flush()
  expect(await next.notes.has('offline')).toBe(false)
})

test('acknowledging a batch keeps a newer edit made during the push', async () => {
  const { endpoint } = await start()
  const db = database(crypto.randomUUID(), { version: 1, tables: { notes: schema } })
  const peer = device(endpoint)
  const pushed: string[][] = []
  const sync = createSync(db, {
    endpoint,
    workspace: 'demo',
    token: () => 'user',
    tables: ['notes'],
    automatic: false,
    fetch: async (url, init) => {
      const response = await fetch(url, init)
      if (new URL(String(url)).searchParams.get('action') === 'push') {
        const ops = JSON.parse(String(init!.body)).operations
        pushed.push(ops.map((op: { key: string }) => op.key))
        if (pushed.length === 1) await db.notes.put({ id: 'b', title: 'updated in flight' })
        if (pushed.length > 2) throw Error('Unexpected retry')
      }
      return response
    },
  })
  cleanup.push(() => {
    sync.dispose()
    db.close()
  })
  await db.notes.bulkPut([{ id: 'a' }, { id: 'b', title: 'original' }, { id: 'c' }])
  await sync.flush()
  await peer.sync.flush()
  expect(pushed).toEqual([['a', 'b', 'c'], ['b']])
  expect(await all(peer)).toEqual([{ id: 'a' }, { id: 'b', title: 'updated in flight' }, { id: 'c' }])
  expect(await sync.stats()).toMatchObject({ pending: 0, conflicts: 0 })
})

test('checking the binding once per batch still rejects a later transaction from another workspace', async () => {
  const { endpoint } = await start()
  const a = device(endpoint)
  await a.notes.bulkPut([{ id: 'a' }, { id: 'b' }])
  a.sync.dispose()
  const other = createSync(a.db, {
    endpoint,
    workspace: 'other',
    token: () => 'user',
    tables: ['notes'],
    automatic: false,
  })
  try {
    await expect(a.notes.bulkPut([{ id: 'a', title: 'wrong' }, { id: 'c' }])).rejects.toThrow(
      'separate database',
    )
    expect(await all(a)).toEqual([{ id: 'a' }, { id: 'b' }])
    expect(await a.sync.stats()).toMatchObject({ pending: 2 })
  } finally {
    other.dispose()
  }
})
