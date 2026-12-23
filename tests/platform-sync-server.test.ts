import { afterEach, expect, test, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import type { Remote } from '../packages/sync/src/index'
import { createSyncServer, restoreBackup, type ServerOptions } from '../packages/sync/src/server'

const release: (() => unknown)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const close of release.splice(0).reverse()) await close()
})
function database() {
  const dir = mkdtempSync(join(process.cwd(), '.sync-test-'))
  release.push(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'data.sqlite')
}
function connect(file: string) {
  const db = new DatabaseSync(file)
  release.push(() => db.close())
  return db
}
function setup(options: Partial<ServerOptions> = {}) {
  const server = createSyncServer({
    file: ':memory:',
    authorize: (id) => ({ id, role: 'owner' }),
    ...options,
  })
  let open = true
  const close = async () => {
    if (open) await server.close()
    open = false
  }
  release.push(close)
  return { ...server, close }
}
async function start(options?: Partial<ServerOptions>) {
  const server = setup(options)
  const endpoint = await server.listen()
  const request = (action: string, body: unknown = {}, w = 'one', headers = {}) =>
    fetch(endpoint + '/v1?workspace=' + w + '&action=' + action, {
      method: 'POST',
      headers: { authorization: 'Bearer writer', ...headers },
      body: JSON.stringify(body),
    })
  const call = async (action: string, body: unknown = {}, status = 200, w = 'one') => {
    const response = await request(action, body, w)
    expect(response.status).toBe(status)
    return response.json()
  }
  const push = (...operations: unknown[]) => call('push', { operations })
  return { ...server, endpoint, call, request, push }
}
const op = (id: string, key = 1, revision = 0, value: object | null = { id: key }) => ({
  id,
  table: 'notes',
  key,
  revision,
  value,
})
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const upload = (bytes: Buffer, offset = 0, end = true, digest = hash(bytes)) => ({
  hash: digest,
  offset,
  data: bytes.toString('base64'),
  end,
})

const blocked = { address: '127.0.0.1', family: 'IPv4', port: 6000 }

test('listen retries a blocked automatic port and closes the replacement listener', async () => {
  const { server, listen, close } = setup()
  const binds = vi.spyOn(server, 'listen')
  // Keep the real sockets and substitute only the first port reported by Node.
  vi.spyOn(server, 'address').mockReturnValueOnce(blocked)
  const endpoint = await listen()
  expect(binds.mock.calls.length).toBeGreaterThan(1)
  expect(new URL(endpoint).port).not.toBe(String(blocked.port))
  const response = await fetch(endpoint + '/health')
  expect(response.ok).toBe(true)
  expect(await response.json()).toEqual({ ok: true })
  await close()
  expect(server.listening).toBe(false)
  expect(server.address()).toBeNull()
})

test('listen passes through an explicit port and host even when Fetch blocks the port', async () => {
  const { server, listen } = setup()
  // Redirect the actual bind so the test does not require port 6000 to be free.
  const bind = server.listen
  const binds = vi.spyOn(server, 'listen')
  binds.mockImplementationOnce((...args) => Reflect.apply(bind, server, [0, ...args.slice(1)]))
  vi.spyOn(server, 'address').mockReturnValueOnce(blocked)
  expect(await listen(blocked.port, 'localhost')).toBe('http://localhost:6000')
  expect(binds).toHaveBeenCalledTimes(1)
  expect(binds.mock.calls[0].slice(0, 2)).toEqual([blocked.port, 'localhost'])
})

test('listen(0) gives up after 16 blocked assignments and releases the last socket', async () => {
  const { server, listen } = setup()
  const address = vi.spyOn(server, 'address')
  for (let i = 0; i < 16; i++) address.mockReturnValueOnce(blocked)
  await expect(listen(0)).rejects.toThrow(/port allowed by Fetch after 16 attempts/)
  expect(address).toHaveBeenCalledTimes(16)
  expect(server.listening).toBe(false)
  expect(server.address()).toBeNull()
  expect(server.listenerCount('error')).toBe(0)
})

test('listen rejects a busy port without leaving a listening callback behind', async () => {
  const { endpoint } = await start()
  const { server, listen } = setup()
  const listeners = server.listeners('listening')
  await expect(listen(Number(new URL(endpoint).port))).rejects.toMatchObject({ code: 'EADDRINUSE' })
  expect(server.listeners('listening')).toEqual(listeners)
  expect(server.listenerCount('error')).toBe(0)
})

test('pushes and repeated refusals reuse the first recount, even when the first write fails', async () => {
  const { push, call } = await start({ maxStorage: 700 })
  const reads = vi.spyOn(StatementSync.prototype, 'get')
  const large = op('big', 8, 0, { text: 'x'.repeat(800) })
  await call('push', { operations: [large] }, 507)
  const first = await push(op('first'))
  const before = (await call('metrics')).bytes
  for (let i = 0; i < 4; ++i) await call('push', { operations: [op('next', 2), large] }, 507)
  expect((await call('metrics')).bytes).toBe(before)
  expect((await push(op('first'))).results).toEqual(first.results)
  expect((await push(op('next', 2))).results[0].remote.revision).toBe(2)
  const scans = reads.mock.contexts.filter(
    (stmt) => stmt instanceof StatementSync && /sum\(.*from docs/i.test(stmt.sourceSQL),
  )
  expect(scans).toHaveLength(1)
})

test('a retained receipt binds the value, table and typed key, independently of the base revision', async () => {
  const file = database()
  const { push, call } = await start({ file })
  const value = { id: 1, data: [{ z: 'old contents', a: 2 }] }
  const first = op('first', 1, 0, value)
  const accepted = await push(first)
  await push(op('delete', 1, 1, null))
  for (const change of [{ table: 'other' }, { key: '1' }, { value: null }, { value: { id: 1 } }])
    await call('push', { operations: [op('rolled back', 2), { ...first, ...change }] }, 409)
  const again = { ...first, revision: 2, value: { data: [{ a: 2, z: 'old contents' }], id: 1 } }
  expect((await push(again)).results).toEqual(accepted.results)
  expect((await call('pull')).changes).toEqual([{ table: 'notes', key: 1, revision: 2, value: null }])
  const db = connect(file)
  expect(db.prepare('SELECT * FROM receipts').all()).toEqual([])
  expect(JSON.stringify(db.prepare('SELECT * FROM acks').all())).not.toContain('old contents')
})

test('compact expires only old receipts, after which the base revision still protects a later edit', async () => {
  const { call, push, compact } = await start({ receiptRetentionMs: 100 })
  const now = Date.now()
  const time = vi.spyOn(Date, 'now').mockReturnValue(now)
  const first = op('old')
  const accepted = await push(first)
  time.mockReturnValue(now + 80)
  const next = op('new', 1, 1, null)
  const latest = await push(next)
  expect(compact('one')).toBe(2)
  expect((await push(first)).results).toEqual(accepted.results)
  time.mockReturnValue(now + 101)
  await call('compact')
  expect((await push(first)).results[0]).toMatchObject({
    conflict: true,
    discardedThrough: 1,
    remote: { revision: 2, value: null },
  })
  expect((await push(next)).results).toEqual(latest.results)
})

test.each(['compact', 'quota'])(
  '%s persists the highest discarded receipt revision per workspace, only on missing-receipt conflicts',
  async (mode) => {
    const file = database()
    // A 46-byte row and one 65-byte receipt fit, two receipts do not.
    const server = await start({
      file,
      receiptRetentionMs: 0,
      maxStorage: mode === 'quota' ? 120 : undefined,
    })
    const first = op('a')
    const second = op('b', 1, 1)
    const third = op('c', 1, 2)
    await server.push(first)
    expect((await server.push(op('stale'))).results[0]).not.toHaveProperty('discardedThrough')
    await server.push(second)
    if (mode === 'compact') server.compact('one')
    const accepted = await server.push(third)
    expect(accepted.results[0]).not.toHaveProperty('discardedThrough')
    await server.close()

    const again = await start({ file })
    const { results } = await again.push(first, third, op('d', 1, 3))
    expect(results[0]).toMatchObject({ conflict: true, discardedThrough: 2, remote: { revision: 3 } })
    expect(results[1]).toEqual(accepted.results[0])
    expect(results[2]).not.toHaveProperty('discardedThrough')
    const other = await again.call('push', { operations: [second] }, 200, 'two')
    expect(other.results[0]).toMatchObject({ conflict: true })
    expect(other.results[0]).not.toHaveProperty('discardedThrough')
  },
)

test('discarding an older revision later cannot move the receipt mark backwards', async () => {
  const { compact, push } = await start({ receiptRetentionMs: 100 })
  const time = vi.spyOn(Date, 'now').mockReturnValue(200)
  await push(op('first'))
  time.mockReturnValue(100)
  await push(op('second', 1, 1))
  time.mockReturnValue(200)
  compact('one')
  expect((await push(op('second', 1, 1))).results[0].discardedThrough).toBe(2)
  time.mockReturnValue(300)
  compact('one')
  expect((await push(op('first'))).results[0].discardedThrough).toBe(2)
})

test('a failed compaction rolls back the discard mark with the receipts', async () => {
  const { compact, push } = await start({ receiptRetentionMs: 0 })
  const first = op('first')
  const accepted = await push(first)
  const exec = DatabaseSync.prototype.exec
  const failure = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (
    this: DatabaseSync,
    sql,
  ) {
    if (sql === 'COMMIT') throw Error('commit failed')
    return exec.call(this, sql)
  })
  expect(() => compact('one')).toThrow('commit failed')
  failure.mockRestore()
  expect((await push(first)).results).toEqual(accepted.results)
  expect((await push(op('stale'))).results[0]).not.toHaveProperty('discardedThrough')
  compact('one')
  expect((await push(first)).results[0]).toMatchObject({ conflict: true, discardedThrough: 1 })
})

test('quota pressure retires oldest receipts first, keeps prompt retries and reclaims eligible files', async () => {
  const { push, call } = await start({ maxStorage: 380 })
  const time = vi.spyOn(Date, 'now').mockReturnValue(100)
  const spare = upload(Buffer.alloc(125))
  await call('upload', spare)
  const current = upload(Buffer.alloc(40, 1))
  await call('upload', current)
  const value = { $attachment: current.hash }
  await push(op('1', 1, 0, value))
  time.mockReturnValue(86401000)
  const reads = vi.spyOn(StatementSync.prototype, 'iterate')
  for (let i = 2; i <= 30; i++) {
    const edit = op(String(i), 1, i - 1, value)
    const accepted = await push(edit)
    expect(accepted).toMatchObject({ previous: i - 1, results: [{ remote: { revision: i } }] })
    expect(await push(edit)).toEqual({ ...accepted, previous: i })
    expect((await call('metrics')).bytes).toBeLessThanOrEqual(380)
  }
  expect((await call('stat', spare)).offset).toBe(0)
  expect((await call('stat', current)).complete).toBe(true)
  expect(
    reads.mock.contexts.some(
      (stmt) => stmt instanceof StatementSync && /from docs/i.test(stmt.sourceSQL),
    ),
  ).toBe(false)
  expect((await push(op('1', 1, 0, value))).results[0].conflict).toBe(true)
  // A live document can fit even when there is no room for its receipt.
  await push(op('large', 1, 30, { text: 'x'.repeat(280) }))
  await call('push', { operations: [op('too big', 1, 31, { text: 'x'.repeat(400) })] }, 507)
  expect((await call('pull')).cursor).toBe(31)
})

test('a workspace over a lowered quota accepts what frees space and nothing that adds to it', async () => {
  const file = database()
  const server = await start({ file })
  const text = 'x'.repeat(1000)
  await server.push(op('1', 1, 0, { text }), op('2', 2, 0, { text }), op('3', 3, 0, { text }))
  await server.close()

  const { push, call } = await start({ file, maxStorage: 1500 })
  const before = (await call('metrics')).bytes
  await call('push', { operations: [op('add', 4, 0, {})] }, 507)
  await call('push', { operations: [op('grow', 1, 1, { text: text + 'x' })] }, 507)
  await call('upload', upload(Buffer.alloc(10)), 507)
  const [edited, shrunk] = (await push(op('same', 1, 1, { text }), op('shrink', 2, 2, {}))).results
  expect(edited.remote.revision).toBe(4)
  expect(shrunk.remote.value).toEqual({})
  // Still over the quota. A batch counts as a whole, so a deletion can pay for a new row.
  const removal = op('delete', 1, 4, null)
  const { results } = await push(removal, op('add', 4, 0, {}))
  expect(results.map((r: { remote: Remote }) => r.remote.revision)).toEqual([6, 7])
  expect((await call('metrics')).bytes).toBeLessThan(before - 1900)
  expect((await call('pull')).changes.map((r: Remote) => r.key)).toEqual([3, 2, 1, 4])
  // Room for receipts again.
  expect((await push(removal)).results[0]).not.toHaveProperty('conflict')
})

test('shared attachment references survive rollback, older writers and cleanup under pressure', async () => {
  const file = database()
  const { call, push, cleanup } = await start({ file, maxStorage: 1100 })
  const db = connect(file)
  const image = upload(Buffer.alloc(200))
  const ref = { $attachment: image.hash }
  db.prepare('INSERT INTO files VALUES(?,?,?,?,?)').run(
    'one',
    image.hash,
    Buffer.alloc(200),
    1,
    Date.now(),
  )
  expect(await call('stat', image)).toEqual({ offset: 200, complete: true })
  await push(op('a', 1, 0, { refs: [ref, ref] }), op('b', 2, 0, ref))
  await call('push', { operations: [op('del', 1, 1, null), op('b', 3)] }, 409)
  await push(op('del', 1, 1, null))
  expect(cleanup('one', Date.now() + 1)).toBe(0)
  legacyWrite(db, 'c', 3, ref)
  legacyWrite(db, 'd', 2, null)
  expect(cleanup('one', Date.now() + 1)).toBe(0)
  await push(op('last', 3, 4, null))
  expect(cleanup('one', Date.now() + 1)).toBe(1)
  expect((await call('metrics')).bytes).toBe(recount(db, 'one'))
})

test('pull sends only the newest row per key across compaction and deletes obsolete references', async () => {
  const file = database()
  const { call, push, cleanup, compact } = await start({ file })
  const image = upload(Buffer.from('image'))
  await call('upload', image)
  await push(op('stable'), op('photo', 2, 0, { nested: [{ $attachment: image.hash }] }))
  await push(op('edit', 2, 2), op('add', 3), op('erase', 2, 3, null))
  const expected = {
    changes: [
      { table: 'notes', key: 3, value: { id: 3 }, revision: 4 },
      { table: 'notes', key: 2, value: null, revision: 5 },
    ],
    cursor: 5,
    more: false,
  }
  expect(await call('pull', { cursor: 1 })).toEqual(expected)
  expect(cleanup('one', Date.now() + 1)).toBe(1)
  const db = connect(file)
  expect(db.prepare('SELECT * FROM log').all()).toEqual([])
  expect(db.prepare('SELECT rev FROM floors WHERE w=?').get('one')?.rev).toBe(5)
  expect(compact('one')).toBe(5)
  expect(await call('pull', { cursor: 1 })).toEqual(expected)
  expect((await push(op('again', 2, 5))).results[0].remote.revision).toBe(6)
})

function legacyWrite(db: DatabaseSync, id: string, key: number, value: object | null) {
  db.exec('BEGIN')
  const args = ['one', 'notes', JSON.stringify(key), JSON.stringify(value)]
  const revision = Number(
    db.prepare('INSERT INTO log(w,t,k,v) VALUES(?,?,?,?)').run(...args).lastInsertRowid,
  )
  const result = { id, remote: { table: 'notes', key, value, revision } }
  db.prepare('INSERT OR REPLACE INTO docs VALUES(?,?,?,?,?)').run(...args, revision)
  db.prepare('INSERT INTO receipts VALUES(?,?,?,?)').run('one', 'writer', id, JSON.stringify(result))
  db.exec('COMMIT')
  return result
}

test('rows that 1.1.0 changed leave the devices of everyone who cannot read them', async () => {
  const file = database()
  const options: Partial<ServerOptions> = {
    file,
    authorize: (id) => ({ id, role: 'owner', read: { team: [id === 'writer' ? 1 : 2] } }),
    tables: { notes: { read: 'team' } },
  }
  const first = await start(options)
  await first.push(op('a', 1, 0, { id: 1, team: 1 }), op('b', 2, 0, { id: 2, team: 1 }))
  await first.close()
  // It has no rules, so the whole workspace could read these.
  const db = connect(file)
  legacyWrite(db, 'c', 1, { id: 1, team: 2 })
  legacyWrite(db, 'd', 1, { id: 1, team: 3 })
  const again = await start(options)
  expect((await again.call('pull', { cursor: 2 })).changes).toEqual([
    { table: 'notes', key: 1, value: null, revision: 4 },
  ])
  // Later changes say who could read the row as before.
  await again.push(op('e', 2, 2, null))
  const { changes } = await (
    await again.request('pull', { cursor: 2 }, 'one', { authorization: 'Bearer reader' })
  ).json()
  expect(changes).toEqual([{ table: 'notes', key: 1, value: null, revision: 4 }])
  expect((await again.call('metrics')).bytes).toBeGreaterThan(0)
})

test('a 1.1.0 snapshot, retries, files and upload survive upgrade, downgrade writes and reopening', async () => {
  const file = database()
  const db = connect(file)
  db.exec(`
    CREATE TABLE log(rev INTEGER PRIMARY KEY AUTOINCREMENT,w TEXT,t TEXT,k TEXT,v TEXT);
    CREATE INDEX changes ON log(w,rev);
    CREATE TABLE docs(w TEXT,t TEXT,k TEXT,v TEXT,rev INTEGER,PRIMARY KEY(w,t,k));
    CREATE INDEX snapshot ON docs(w,rev);
    CREATE TABLE receipts(w TEXT,u TEXT,id TEXT,result TEXT,PRIMARY KEY(w,u,id));
    CREATE TABLE files(w TEXT,h TEXT,data BLOB,complete INTEGER,modified INTEGER,PRIMARY KEY(w,h));
    CREATE TABLE floors(w TEXT PRIMARY KEY,rev INTEGER);
    CREATE TABLE histories(n INTEGER PRIMARY KEY,id TEXT,rev INTEGER);
    INSERT INTO histories VALUES(1,'old',0),(2,'restored',1);
  `)
  const first = legacyWrite(db, 'a', 1, { id: 1 })
  legacyWrite(db, 'b', 2, { id: 2 })
  db.exec("INSERT INTO floors VALUES('one',2); DELETE FROM log")
  legacyWrite(db, 'c', 2, null)
  const full = Buffer.from('old file'),
    pending = Buffer.from('still uploading')
  const insert = db.prepare('INSERT INTO files VALUES(?,?,?,?,?)')
  insert.run('one', hash(full), full, 1, 10)
  insert.run('one', hash(pending), pending.subarray(0, 5), 0, 11)
  const server = await start({ file })
  expect((await server.call('pull', { cursor: 1, snapshot: true })).changes).toEqual([
    { table: 'notes', key: 2, value: null, revision: 3 },
  ])
  expect((await server.call('session')).histories).toEqual([
    { id: 'old', revision: 0 },
    { id: 'restored', revision: 1 },
  ])
  expect((await server.push(op('a'))).results).toEqual([first])
  await server.call('push', { operations: [op('a', 3)] }, 409)
  expect((await server.call('download', upload(full))).data).toBe(full.toString('base64'))
  expect(await server.call('stat', upload(pending))).toEqual({ offset: 5, complete: false })
  await server.call('upload', upload(pending.subarray(5), 5, true, hash(pending)))
  await server.push(op('d', 3))
  await server.close()
  // The 1.1.0 pull implementation requests a snapshot below this floor.
  expect(db.prepare("SELECT rev FROM floors WHERE w='one'").get()?.rev).toBe(4)
  expect(
    db
      .prepare("SELECT rev FROM docs WHERE w='one' ORDER BY rev")
      .all()
      .map((r) => r.rev),
  ).toEqual([1, 3, 4])
  expect(db.prepare('SELECT complete FROM files WHERE h=?').get(hash(full))?.complete).toBe(1)
  const fifth = legacyWrite(db, 'e', 1, { id: 1, n: 2 })
  expect(fifth.remote.revision).toBe(5)
  const again = await start({ file })
  expect((await again.call('pull', { cursor: 4 })).changes).toEqual([fifth.remote])
  expect((await again.call('download', upload(pending))).data).toBe(pending.toString('base64'))
  expect((await again.push(op('e', 1, 1, fifth.remote.value))).results).toEqual([fifth])
  expect((await again.push(op('f', 1, 5))).results[0].remote.revision).toBe(6)
})

test('an interrupted conversion leaves legacy receipts, rows and revisions intact for retry', async () => {
  const file = database()
  const server = await start({ file })
  await server.close()
  const db = connect(file)
  const result = legacyWrite(db, 'original', 1, { id: 1 })
  db.exec("INSERT INTO receipts VALUES('one','writer','broken','{')")
  await expect(start({ file })).rejects.toThrow()
  expect(db.prepare('SELECT count(*) AS n FROM receipts').get()?.n).toBe(2)
  expect(db.prepare('SELECT count(*) AS n FROM acks').get()?.n).toBe(0)
  expect(db.prepare('SELECT rev FROM log').get()?.rev).toBe(1)
  expect(db.prepare('SELECT rev FROM docs').get()?.rev).toBe(1)
  db.exec("DELETE FROM receipts WHERE id='broken'")
  const again = await start({ file })
  expect((await again.push(op('original'))).results).toEqual([result])
})

function recount(db: DatabaseSync, w: string) {
  const sum = (expr: string, table: string) =>
    Number(db.prepare('SELECT sum(' + expr + ') AS n FROM ' + table + ' WHERE w=?').get(w)?.n ?? 0)
  return (
    sum('length(cast(v AS blob))+length(t)+length(k)+32', 'docs') +
    sum('length(data)', 'chunks') +
    sum('length(digest)+length(id)+32', 'acks')
  )
}

test('random writes, external commits, rollback, cleanup and restore agree with a full recount', async () => {
  let file = database(),
    server = await start({ file, receiptRetentionMs: 0 }),
    db = connect(file)
  let seed = 452
  const random = (n: number) => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed % n
  }
  for (let i = 0; i < 90; i++) {
    const w = random(3) ? 'one' : 'two'
    const k = random(5)
    const revision = Number(
      db.prepare('SELECT rev FROM docs WHERE w=? AND k=?').get(w, String(k))?.rev ?? 0,
    )
    const edit = op('é🚀' + i, k, revision, random(3) ? { id: k, text: '日'.repeat(random(50)) } : null)
    const part = Buffer.alloc(1 + random(128), i)
    switch (random(10)) {
      case 0:
      case 1:
      case 2:
        await server.call('push', { operations: [edit, edit] }, 200, w)
        break
      case 3:
        await server.call('push', { operations: [edit, { ...edit, key: k + 10 }] }, 409, w)
        break
      case 4:
        await server.call('upload', upload(part), 200, w)
        break
      case 5: {
        const digest = hash(Buffer.concat([part, part]))
        await server.call('upload', upload(part, 0, false, digest), 200, w)
        await server.call('upload', upload(Buffer.from('wrong'), part.length, true, digest), 422, w)
        break
      }
      case 6:
        server.cleanup(w, Date.now() + 1)
        break
      case 7:
        server.compact(w)
        break
      case 8:
        legacyWrite(db, 'other' + i, k, { id: k, from: 'legacy' })
        break
      case 9: {
        const path = database()
        server.backup(path)
        await server.close()
        file = database()
        restoreBackup(path, file)
        server = await start({ file, receiptRetentionMs: 0 })
        db = connect(file)
      }
    }
    for (const workspace of ['one', 'two']) {
      const metrics = await server.call('metrics', {}, 200, workspace)
      expect(metrics.bytes).toBe(recount(db, workspace))
    }
  }
}, 20000)

test('chunks survive a mid-upload backup, arbitrary offsets, digest failure and cleanup', async () => {
  const file = database()
  const first = await start({ file })
  const data = Buffer.from(Uint8Array.from({ length: 135000 }, (_, i) => i % 251)),
    digest = hash(data)
  const part = upload(data.subarray(0, 65536), 0, false, digest)
  await first.call('upload', part)
  await first.call('upload', upload(data.subarray(65536, 72000), 65536, false, digest))
  const db = connect(file)
  expect(db.prepare('SELECT length(data) AS n FROM chunks ORDER BY start').all()).toEqual([
    { n: 65536 },
    { n: 6464 },
  ])
  const backup = database(),
    restored = database()
  first.backup(backup)
  restoreBackup(backup, restored)
  const { call, cleanup } = await start({
    file: restored,
    maxAttachment: data.length,
    maxStorage: data.length,
  })
  await call('download', part, 404)
  expect(await call('upload', part)).toEqual({ offset: 72000, complete: false })
  await call('upload', upload(Buffer.alloc(63001), 72000, true, digest), 413)
  await call('upload', upload(Buffer.from('bad'), 72000, true, digest), 422)
  expect((await call('metrics')).bytes).toBe(0)
  await call('upload', part)
  await call('upload', upload(data.subarray(65536, 131072), 65536, false, digest))
  await call('upload', upload(Buffer.alloc(4000)), 507)
  await call('upload', upload(data.subarray(131072), 131072, true, digest))
  expect(await call('upload', part)).toEqual({ offset: data.length, complete: true })
  for (const offset of [0, 65530, 131072, data.length])
    expect(await call('download', { hash: digest, offset })).toEqual({
      size: data.length,
      data: data.subarray(offset, offset + 65536).toString('base64'),
    })
  expect(cleanup('one', Date.now() + 1)).toBe(1)
  expect((await call('metrics')).bytes).toBe(0)
  expect(connect(restored).prepare('SELECT * FROM chunks').all()).toEqual([])
  const empty = upload(Buffer.alloc(0))
  await call('upload', empty)
  expect(await call('download', empty)).toEqual({ size: 0, data: '' })
})

test('limit can exceed maxBatch, respects the row cap and rejects invalid input', async () => {
  const { call, push } = await start({ maxBatch: 2, maxPullRows: 4 })
  for (let i = 1; i <= 6; i++) await push(op(String(i), i))
  expect((await call('pull', { limit: 10 })).changes).toHaveLength(4)
  expect((await call('pull')).changes).toHaveLength(2)
  expect(await call('pull', { limit: 1, cursor: 2, snapshot: true })).toMatchObject({
    cursor: 3,
    more: true,
  })
  expect(await call('pull', { limit: 4, cursor: 2 })).toMatchObject({ cursor: 6, more: false })
  for (const limit of [null, 0, -1, 1.5, '2', true, [], {}, 2 ** 53]) await call('pull', { limit }, 400)
})

test('pull bounds actual UTF-8 response bytes and always advances past an oversized row', async () => {
  const { call, push } = await start({ maxPullBytes: 240 })
  await push(
    op('a', 1, 0, { s: 'é'.repeat(45) }),
    op('b', 2, 0, { s: 'é'.repeat(45) }),
    op('c', 3, 0, { s: 'x'.repeat(500) }),
    op('d', 4),
  )
  for (let cursor = 0; cursor < 4; cursor++) {
    const page = await call('pull', { cursor, limit: 100 })
    expect(page).toMatchObject({ cursor: cursor + 1, more: cursor !== 3 })
    expect(page.changes).toHaveLength(1)
    if (cursor !== 2) expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(240)
  }
})

test('ready and committed event ids are workspace revisions without replay or rollback hints', async () => {
  const { call, push, request } = await start()
  const first = op('first')
  await push(first)
  await call('push', { operations: [op('other')] }, 200, 'two')
  const events = await request('events')
  const reader = events.body!.pipeThrough(new TextDecoderStream()).getReader()
  try {
    expect((await reader.read()).value).toBe('event: ready\nid: 1\ndata: ready\n\n')
    await push(first)
    await call('push', { operations: [op('new', 2), op('first', 3)] }, 409)
    await call('push', { operations: [op('other2', 2)] }, 200, 'two')
    await push(op('two', 2), op('three', 3))
    expect((await reader.read()).value).toBe('id: 5\ndata: change\n\n')
  } finally {
    await reader.cancel()
  }
})

test('only explicit origins receive CORS on preflight, streams, errors and normal replies', async () => {
  const origin = 'http://localhost:5173'
  const { endpoint, request } = await start({ cors: [origin] })
  const preflight = (origin: string) =>
    fetch(endpoint + '/v1?workspace=one&action=pull', {
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type',
      },
    })
  const allowed = await preflight(origin)
  expect(allowed.status).toBe(204)
  expect(allowed.headers.get('access-control-allow-methods')).toContain('POST')
  expect(allowed.headers.get('access-control-allow-headers')?.toLowerCase()).toMatch(
    /authorization.*content-type/,
  )
  for (const res of [
    allowed,
    await request('pull', {}, 'one', { origin }),
    await request('pull', {}, 'one', { origin, authorization: '' }),
    await request('events', {}, 'one', { origin }),
  ]) {
    expect(res.headers.get('access-control-allow-origin')).toBe(origin)
    expect(res.headers.get('vary')).toContain('Origin')
    await res.body?.cancel()
  }
  const denied = origin + '.invalid'
  const closed = await start()
  for (const res of [
    await preflight(denied),
    await request('session', {}, 'one', { origin: denied }),
    await closed.request('pull', {}, 'one', { origin }),
  ])
    expect([...res.headers.keys()].some((key) => key.startsWith('access-control-'))).toBe(false)
  const custom = await start({ cors: async (value) => value === origin })
  expect(
    (await custom.request('session', {}, 'one', { origin })).headers.get('access-control-allow-origin'),
  ).toBe(origin)
  expect(
    (await custom.request('session', {}, 'one', { origin: denied })).headers.has(
      'access-control-allow-origin',
    ),
  ).toBe(false)
})

test('CLI parses comma-separated QUARK_CORS origins', async () => {
  const create = vi.fn(() => ({ backup: vi.fn(), close: vi.fn() }))
  vi.doMock('../packages/sync/src/server.js', () => ({
    createSyncServer: create,
    demoCredentials: () => ({}),
  }))
  const argv = process.argv
  try {
    vi.stubEnv('QUARK_CORS', 'http://localhost:5173, http://localhost:8000, ')
    vi.stubEnv('QUARK_TOKEN', 'test')
    process.argv = ['node', 'cli', 'backup', 'unused']
    await import('../packages/sync/src/cli')
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ cors: ['http://localhost:5173', 'http://localhost:8000'] }),
    )
  } finally {
    process.argv = argv
    vi.unstubAllEnvs()
    vi.doUnmock('../packages/sync/src/server.js')
    vi.resetModules()
  }
})

test('inactive rate limits are removed even without another request from that user', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  const { request, close } = await start({ requestsPerMinute: 1 })
  const remove = vi.spyOn(Map.prototype, 'delete')
  const send = () => request('pull', {}, 'one', { authorization: 'Bearer idle-principal' })
  expect((await send()).status).toBe(200)
  expect((await send()).status).toBe(429)
  vi.advanceTimersByTime(120000)
  expect(remove).toHaveBeenCalledWith('idle-principal')
  expect((await send()).status).toBe(200)
  await close()
})

test('log identifies session requests', async () => {
  const log = vi.fn()
  const { call } = await start({ log })
  await call('session')
  expect(log).toHaveBeenCalledWith(expect.objectContaining({ action: 'session', status: 200 }))
})

test('log receives private server errors without exposing them', async () => {
  const log = vi.fn()
  const failure = Error('private upstream message')
  const { call } = await start({
    log,
    authorize: (id, w) => {
      if (w === 'broken') throw failure
      return { id, role: 'owner' }
    },
  })
  expect(await call('pull', {}, 500, 'broken')).toEqual({ error: 500 })
  expect(log).toHaveBeenCalledWith(expect.objectContaining({ status: 500, error: failure }))
})

test('non-object bodies and malformed operations return 400', async () => {
  const { call, endpoint } = await start()
  for (const body of [null, [], true, 1, 'string']) await call('pull', body, 400)
  await call('push', { operations: [null] }, 400)
  await call('session', [], 400)
  const invalid = await fetch(endpoint + '/v1?workspace=one&action=pull', {
    method: 'POST',
    headers: { authorization: 'Bearer writer' },
    body: '{',
  })
  expect(invalid.status).toBe(400)
})

test('S1 allowed preflights cache the access grant for ten minutes', async () => {
  const origin = 'http://localhost:5173'
  const { endpoint } = await start({ cors: [origin] })
  for (const host of [origin, origin + '.invalid']) {
    const response = await fetch(endpoint + '/v1?workspace=one&action=push', {
      method: 'OPTIONS',
      headers: { origin: host, 'access-control-request-method': 'POST' },
    })
    expect(response.headers.get('access-control-max-age')).toBe(host === origin ? '600' : null)
  }
})

test('S2 malformed operation lists are bad requests and oversized lists stay 413', async () => {
  const { call } = await start({ maxBatch: 1 })
  for (const operations of [undefined, null, 1, {}, 'text']) await call('push', { operations }, 400)
  await call('push', { operations: [op('one'), op('two', 2)] }, 413)
  expect((await call('pull')).changes).toEqual([])
})

test('S3 workspace usage evicts the oldest count and recounts it accurately on reuse', async () => {
  const { push, call, compact } = await start()
  await push(op('first'))
  const before = (await call('metrics')).bytes
  for (let i = 0; i < 10000; i++) compact('space' + i)
  const reads = vi.spyOn(StatementSync.prototype, 'get')
  compact('space9999')
  expect((await call('metrics')).bytes).toBe(before)
  expect(
    reads.mock.calls.filter((_, i) =>
      /sum\(.*from docs/i.test((reads.mock.contexts[i] as StatementSync).sourceSQL),
    ),
  ).toEqual([['one', 'one', 'one', 'one']])
})
