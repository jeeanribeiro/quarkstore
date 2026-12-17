import { createServer, type ServerResponse, type IncomingMessage } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, constants } from 'node:fs'
import type { Operation, Remote } from './index.js'
export type Principal = { id: string; role: 'owner' | 'editor' | 'reader' }
export type ServerOptions = {
  file: string
  authorize: (
    token: string,
    workspace: string,
  ) => Principal | undefined | Promise<Principal | undefined>
  maxRequest?: number
  maxStorage?: number
  maxAttachment?: number
  maxBatch?: number
  requestsPerMinute?: number
  log?: (event: { status: number; action: string; ms: number }) => void
}
function check(condition: unknown, status = 400): asserts condition {
  if (!condition) throw Object.assign(Error('Request rejected'), { status })
}
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
export function demoCredentials(workspace = 'demo', ttl = 3600000) {
  const token = randomBytes(32).toString('hex'),
    expires = Date.now() + ttl
  return {
    token,
    expires,
    authorize: (value: string, space: string): Principal | undefined =>
      value === token && space === workspace && Date.now() < expires
        ? { id: 'demo', role: 'owner' }
        : undefined,
  }
}
// The last revision ever assigned. Compaction removes log rows but never reuses their numbers.
const latest = (db: DatabaseSync) =>
  Number(db.prepare("SELECT seq FROM sqlite_sequence WHERE name='log'").get()?.seq ?? 0)
// Revisions only identify a change within one history. A restored copy assigns the same numbers
// again, so each restore adds an entry with the last revision it shares with the one before.
function histories(db: DatabaseSync, restored = false) {
  const id = () => randomBytes(16).toString('hex')
  db.exec('CREATE TABLE IF NOT EXISTS histories(n INTEGER PRIMARY KEY,id TEXT,rev INTEGER)')
  db.prepare('INSERT INTO histories(id,rev) SELECT ?,0 WHERE NOT EXISTS(SELECT 1 FROM histories)').run(
    id(),
  )
  if (restored) db.prepare('INSERT INTO histories(id,rev) VALUES(?,?)').run(id(), latest(db))
  return db.prepare('SELECT id,rev AS revision FROM histories ORDER BY n')
}
export function restoreBackup(source: string, destination: string) {
  const db = new DatabaseSync(source, { readOnly: true })
  try {
    check(db.prepare('PRAGMA integrity_check').get()?.integrity_check === 'ok')
    db.prepare('SELECT rev FROM docs LIMIT 1').all()
  } finally {
    db.close()
  }
  copyFileSync(source, destination, constants.COPYFILE_EXCL)
  const copy = new DatabaseSync(destination)
  try {
    histories(copy, true)
  } finally {
    copy.close()
  }
}
export function createSyncServer(options: ServerOptions) {
  const sql = new DatabaseSync(options.file)
  sql.exec(`
 PRAGMA journal_mode=WAL;
 PRAGMA synchronous=FULL;
 CREATE TABLE IF NOT EXISTS log(rev INTEGER PRIMARY KEY AUTOINCREMENT,w TEXT,t TEXT,k TEXT,v TEXT);
 CREATE INDEX IF NOT EXISTS changes ON log(w,rev);
 CREATE TABLE IF NOT EXISTS docs(w TEXT,t TEXT,k TEXT,v TEXT,rev INTEGER,PRIMARY KEY(w,t,k));
 CREATE INDEX IF NOT EXISTS snapshot ON docs(w,rev);
 CREATE TABLE IF NOT EXISTS receipts(w TEXT,u TEXT,id TEXT,result TEXT,PRIMARY KEY(w,u,id));
 CREATE TABLE IF NOT EXISTS files(w TEXT,h TEXT,data BLOB,complete INTEGER,modified INTEGER,PRIMARY KEY(w,h));
 CREATE TABLE IF NOT EXISTS floors(w TEXT PRIMARY KEY,rev INTEGER);
 `)
  // Restores require an offline server. The history is immutable for this instance.
  const restores = histories(sql).all()
  const history = restores.at(-1)!.id
  const batch = options.maxBatch ?? 64,
    fileLimit = options.maxAttachment ?? 32 * 1024 ** 2
  const streams = new Map<ServerResponse, string>(),
    requests = new Map<string, { at: number; count: number }>()
  let served = 0,
    errors = 0
  const notify = (w: string) => {
    for (const [res, workspace] of streams) if (w === workspace) res.write('data: change\n\n')
  }
  const usage = sql.prepare(`SELECT
 (SELECT coalesce(sum(length(data)),0) FROM files WHERE w=?)+
 (SELECT coalesce(sum(length(cast(v AS blob))+length(t)+length(k)+32),0) FROM log WHERE w=?)+
 (SELECT coalesce(sum(length(cast(v AS blob))+length(t)+length(k)+32),0) FROM docs WHERE w=?)+
 (SELECT coalesce(sum(length(cast(result AS blob))+length(id)+32),0) FROM receipts WHERE w=?) AS bytes`)
  function atomic<T>(w: string, write: () => T) {
    sql.exec('BEGIN IMMEDIATE')
    try {
      const result = write()
      check(Number(usage.get(w, w, w, w)?.bytes) <= (options.maxStorage ?? 512 * 1024 ** 2), 507)
      sql.exec('COMMIT')
      return result
    } catch (err) {
      sql.exec('ROLLBACK')
      throw err
    }
  }
  const document = (row: any): Remote => ({
    table: row.t,
    key: JSON.parse(row.k),
    value: JSON.parse(row.v),
    revision: row.rev,
  })
  const find = sql.prepare('SELECT * FROM docs WHERE w=? AND t=? AND k=?')
  function push(w: string, u: string, op: Operation) {
    const { id, table, key, value, revision } = op,
      k = JSON.stringify(key)
    check(
      typeof id === 'string' &&
        id.length > 0 &&
        id.length <= 128 &&
        typeof table === 'string' &&
        table.length > 0 &&
        table.length <= 128 &&
        !table.startsWith('$'),
    )
    check(
      (typeof key === 'string' || typeof key === 'number') &&
        k.length <= 1024 &&
        Number.isSafeInteger(revision) &&
        revision >= 0,
    )
    check(value === null || (value && typeof value === 'object' && !Array.isArray(value)))
    const receipt = sql.prepare('SELECT result FROM receipts WHERE w=? AND u=? AND id=?').get(w, u, id)
    if (receipt) return JSON.parse(String(receipt.result))
    const current = find.get(w, table, k)
    if ((current?.rev ?? 0) !== revision)
      return {
        id,
        conflict: true,
        remote: current ? document(current) : { key, table, value: null, revision: 0 },
      }
    for (const h of references(value))
      check(sql.prepare('SELECT 1 FROM files WHERE w=? AND h=? AND complete=1').get(w, h), 409)
    const v = JSON.stringify(value)
    const rev = Number(
      sql.prepare('INSERT INTO log(w,t,k,v) VALUES(?,?,?,?)').run(w, table, k, v).lastInsertRowid,
    )
    sql.prepare('INSERT OR REPLACE INTO docs VALUES(?,?,?,?,?)').run(w, table, k, v, rev)
    const result = { id, remote: { table, key, value, revision: rev } }
    sql.prepare('INSERT INTO receipts VALUES(?,?,?,?)').run(w, u, id, JSON.stringify(result))
    return result
  }
  function references(value: any, set = new Set<string>()) {
    if (value && typeof value === 'object') {
      if (Object.hasOwn(value, '$attachment')) {
        check(typeof value.$attachment === 'string' && /^[a-f0-9]{64}$/.test(value.$attachment))
        set.add(value.$attachment)
      }
      for (const x of Object.values(value)) references(x, set)
    }
    return set
  }
  function compact(w: string) {
    const max = Number(sql.prepare('SELECT max(rev) AS rev FROM docs WHERE w=?').get(w)?.rev ?? 0)
    sql.prepare('INSERT OR REPLACE INTO floors VALUES(?,?)').run(w, max)
    sql.prepare('DELETE FROM log WHERE w=? AND rev<=?').run(w, max)
    return max
  }
  function cleanup(w: string, before = Date.now() - 86400000) {
    const used = new Set<string>()
    for (const source of ['docs', 'log'])
      for (const row of sql.prepare('SELECT v AS value FROM ' + source + ' WHERE w=?').iterate(w))
        references(JSON.parse(String(row.value)), used)
    let count = 0
    for (const row of sql.prepare('SELECT h FROM files WHERE w=? AND modified<?').all(w, before)) {
      const h = String(row.h)
      if (!used.has(h))
        count += Number(sql.prepare('DELETE FROM files WHERE w=? AND h=?').run(w, h).changes)
    }
    return count
  }
  function file(w: string, action: string, b: any) {
    const h = b.hash
    check(typeof h === 'string' && /^[0-9a-f]{64}$/.test(h))
    const row = sql
      .prepare('SELECT length(data) AS size,complete FROM files WHERE w=? AND h=?')
      .get(w, h)
    const offset = Number(row?.size ?? 0)
    if (action === 'stat') return { offset, complete: !!row?.complete }
    if (action === 'download') {
      check(row?.complete, 404)
      check(Number.isSafeInteger(b.offset) && b.offset >= 0 && b.offset <= offset)
      const part = sql
        .prepare('SELECT substr(data,?,65536) AS part FROM files WHERE w=? AND h=?')
        .get(b.offset + 1, w, h)!
      return { data: Buffer.from(part.part as Uint8Array).toString('base64'), size: offset }
    }
    check(action === 'upload' && typeof b.data === 'string' && b.data.length <= 87384)
    if (row?.complete || b.offset !== offset) return { offset, complete: !!row?.complete }
    const chunk = Buffer.from(b.data, 'base64'),
      size = offset + chunk.length
    check(size <= fileLimit, 413)
    check(chunk.length || b.end)
    sql
      .prepare(
        'INSERT INTO files VALUES(?,?,?,0,?) ON CONFLICT(w,h) DO UPDATE SET data=CAST(data||excluded.data AS BLOB),modified=excluded.modified',
      )
      .run(w, h, chunk, Date.now())
    if (b.end) {
      const data = sql.prepare('SELECT data FROM files WHERE w=? AND h=?').get(w, h)!.data as Uint8Array
      if (hash(data) !== h) {
        sql.prepare('DELETE FROM files WHERE w=? AND h=?').run(w, h)
        return { corrupt: true }
      }
      sql.prepare('UPDATE files SET complete=1 WHERE w=? AND h=?').run(w, h)
    }
    return { offset: size, complete: !!b.end }
  }
  async function handle(req: IncomingMessage, res: ServerResponse) {
    // Anyone can send a target such as // that is not a URL. Answer it like any bad request.
    const url = URL.parse(req.url ?? '/', 'http://localhost')
    const action = url?.searchParams.get('action') ?? '',
      w = url?.searchParams.get('workspace') ?? ''
    const reply = (data: any, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(JSON.stringify(data))
    }
    const start = Date.now()
    served++
    res.once('finish', () =>
      options.log?.({
        ms: Date.now() - start,
        status: res.statusCode,
        action: [
          'pull',
          'push',
          'stat',
          'upload',
          'download',
          'compact',
          'events',
          'cleanup',
          'metrics',
        ].includes(action)
          ? action
          : 'other',
      }),
    )
    try {
      check(url)
      if (url.pathname === '/health') {
        reply({ ok: !!sql.prepare('SELECT 1').get() })
        return
      }
      check(url.pathname.endsWith('/v1') && req.method === 'POST' && w && w.length <= 128, 404)
      const header = req.headers.authorization
      check(header?.startsWith('Bearer '), 401)
      const user = await options.authorize(header!.slice(7), w)
      check(user?.id && ['reader', 'editor', 'owner'].includes(user.role), 403)
      if (action === 'session') {
        reply({ id: user.id, role: user.role, revision: latest(sql), histories: restores })
        return
      }
      const now = Date.now()
      let rate = requests.get(user.id)
      if (!rate || now - rate.at >= 60000) {
        rate = { at: now, count: 0 }
        requests.set(user.id, rate)
      }
      check(++rate.count <= (options.requestsPerMinute ?? 2400), 429)
      if (action === 'events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
        res.write(': ready\n\n')
        streams.set(res, w)
        const timer = setTimeout(() => res.end(), 25000)
        res.on('close', () => {
          clearTimeout(timer)
          streams.delete(res)
        })
        return
      }
      const parts: Buffer[] = [],
        limit = options.maxRequest ?? 2 * 1024 ** 2
      let length = 0
      for await (const chunk of req) {
        length += chunk.length
        // Read an oversized body to its end without keeping it. Its unread bytes would
        // otherwise block the next request on the same connection.
        if (length <= limit) parts.push(chunk)
      }
      check(length <= limit, 413)
      const body = JSON.parse(Buffer.concat(parts).toString() || '{}')
      // An in-flight cycle may reconnect to a restored instance with reused revisions.
      // Legacy clients omit history. New clients restart from session on the next flush.
      if (action === 'pull' || action === 'push')
        check(body.history === undefined || body.history === history, 412)
      if (action === 'pull') {
        const cursor = body.cursor ?? 0
        check(Number.isSafeInteger(cursor) && cursor >= 0)
        const floor = Number(sql.prepare('SELECT rev FROM floors WHERE w=?').get(w)?.rev ?? 0)
        if (cursor < floor && !body.snapshot) {
          reply({ expired: true })
          return
        }
        const rows = sql
          .prepare(
            'SELECT * FROM ' +
              (body.snapshot ? 'docs' : 'log') +
              ' WHERE w=? AND rev>? ORDER BY rev LIMIT ?',
          )
          .all(w, cursor, batch + 1)
        const changes = rows.slice(0, batch).map(document)
        reply({ changes, cursor: changes.at(-1)?.revision ?? cursor, more: rows.length > batch })
        return
      }
      if (action === 'stat' || action === 'download') {
        reply(file(w, action, body))
        return
      }
      check(user.role !== 'reader', 403)
      if (action === 'push') {
        check(Array.isArray(body.operations) && body.operations.length <= batch, 413)
        const results = atomic(w, () => body.operations.map((op: Operation) => push(w, user.id, op)))
        reply({ results })
        if (results.some((r: any) => !r.conflict)) notify(w)
        return
      }
      if (action === 'upload') {
        const result = atomic(w, () => file(w, action, body))
        check(!result.corrupt, 422)
        reply(result)
        return
      }
      check(user.role === 'owner', 403)
      if (action === 'compact') reply({ cursor: compact(w) })
      else if (action === 'cleanup') reply({ removed: cleanup(w) })
      else if (action === 'metrics')
        reply({ requests: served, errors, bytes: usage.get(w, w, w, w)?.bytes })
      else reply({}, 404)
    } catch (e) {
      errors++
      const status = (e as any)?.status ?? (e instanceof SyntaxError ? 400 : 500)
      if (!res.headersSent) reply({ error: status }, status)
    }
  }
  // A request that fails unexpectedly loses its own connection, not the whole process.
  const server = createServer((req, res) => void handle(req, res).catch(() => res.destroy()))
  return {
    server,
    handle,
    compact,
    cleanup,
    backup(path: string) {
      sql.prepare('VACUUM INTO ?').run(path)
    },
    listen(port = 0, host = '127.0.0.1') {
      return new Promise<string>((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          server.off('error', reject)
          const address = server.address()
          resolve('http://' + host + ':' + (typeof address === 'object' && address?.port))
        })
      })
    },
    async close() {
      for (const res of streams.keys()) res.end()
      if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()))
      sql.close()
    },
  }
}
