import { createServer, type ServerResponse, type IncomingMessage } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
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
  maxPullRows?: number
  maxPullBytes?: number
  receiptRetentionMs?: number
  cors?: readonly string[] | ((origin: string) => boolean | Promise<boolean>)
  requestsPerMinute?: number
  log?: (event: { status: number; action: string; ms: number; error?: unknown }) => void
}
function check(condition: unknown, status = 400): asserts condition {
  if (!condition) throw Object.assign(Error('Request rejected'), { status })
}
const day = 86400000
const chunkSize = 65536
const maxListenAttempts = 16
// https://fetch.spec.whatwg.org/#port-blocking
const blockedPorts = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103,
  104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513,
  514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720,
  1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
])
// Object key order and the base revision can change between attempts.
function fingerprint({ table, key, value }: Remote) {
  const json = JSON.stringify([table, key, value], (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((key) => [key, v[key]]),
        )
      : v,
  )
  return createHash('sha256').update(json).digest()
}

type Usage = { live: number; receipts: number }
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
// Deleting log rows leaves the AUTOINCREMENT sequence intact for both server versions.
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
 CREATE TABLE IF NOT EXISTS acks(w TEXT,u TEXT,id TEXT,digest BLOB,rev INTEGER,created INTEGER,PRIMARY KEY(w,u,id));
 CREATE INDEX IF NOT EXISTS expiry ON acks(w,created);
 CREATE TABLE IF NOT EXISTS discarded(w TEXT PRIMARY KEY,rev INTEGER);
 CREATE TRIGGER IF NOT EXISTS discard_ack AFTER DELETE ON acks BEGIN
   INSERT INTO discarded VALUES(OLD.w,OLD.rev)
   ON CONFLICT(w) DO UPDATE SET rev=excluded.rev WHERE excluded.rev>discarded.rev;
 END;
 CREATE TABLE IF NOT EXISTS attachments(w TEXT,h TEXT,size INTEGER,complete INTEGER,modified INTEGER,refs INTEGER DEFAULT 0,PRIMARY KEY(w,h));
 CREATE INDEX IF NOT EXISTS age ON attachments(w,modified) WHERE refs=0;
 CREATE TABLE IF NOT EXISTS chunks(w TEXT,h TEXT,start INTEGER,data BLOB,PRIMARY KEY(w,h,start));
 `)
  // Restores require an offline server. The history is immutable for this instance.
  const restores = histories(sql).all()
  const history = restores.at(-1)!.id
  const batch = options.maxBatch ?? 500,
    pageRows = options.maxPullRows ?? 1000,
    pageBytes = options.maxPullBytes ?? 1024 ** 2,
    fileLimit = options.maxAttachment ?? 32 * 1024 ** 2,
    quota = options.maxStorage ?? 512 * 1024 ** 2,
    retention = options.receiptRetentionMs ?? 42 * day
  const streams = new Map<ServerResponse, string>(),
    requests = new Map<string, { at: number; count: number }>()
  let served = 0,
    errors = 0
  const head = sql.prepare('SELECT max(rev) AS rev FROM docs WHERE w=?')
  const revisionOf = (w: string) => Number(head.get(w)?.rev ?? 0)
  const saveReceipt = sql.prepare('INSERT OR REPLACE INTO acks VALUES(?,?,?,?,?,?)')
  const saveFile = sql.prepare(
    'INSERT OR REPLACE INTO attachments(w,h,size,complete,modified) VALUES(?,?,?,?,?)',
  )
  const link = sql.prepare('UPDATE attachments SET refs=refs+? WHERE w=? AND h=? AND complete=1')
  const append = sql.prepare('INSERT INTO chunks VALUES(?,?,?,?)')
  const removeChunks = sql.prepare('DELETE FROM chunks WHERE w=? AND h=?')

  // 1.1.0 reads receipts verbatim and inserts without column names. Leave its tables intact.
  function upgrade() {
    const changed = new Set<string>()
    const floors = sql.prepare(
      'INSERT OR REPLACE INTO floors SELECT w,max(rev) FROM log GROUP BY w RETURNING w',
    )
    for (const { w } of floors.iterate()) changed.add(String(w))
    sql.exec('DELETE FROM log')
    const now = Date.now()
    for (const { w, u, id, result } of sql.prepare('SELECT * FROM receipts').iterate()) {
      changed.add(String(w))
      const { remote } = JSON.parse(String(result))
      saveReceipt.run(w, u, id, fingerprint(remote), remote.revision, now)
    }
    sql.exec('DELETE FROM receipts')
    // Keep finished legacy blobs readable on downgrade. A complete copy wins over any
    // interrupted transfer of the same digest, otherwise resume the longer prefix.
    const legacy = sql.prepare(`
      SELECT f.w,f.h,length(data) AS size,f.complete,f.modified
      FROM files f LEFT JOIN attachments a ON a.w=f.w AND a.h=f.h
      WHERE a.h IS NULL OR (a.complete=0 AND (f.complete=1 OR length(data)>a.size))
        OR (f.complete=1 AND f.modified>a.modified)`)
    const read = sql.prepare('SELECT substr(data,?,1048576) AS part FROM files WHERE w=? AND h=?')
    for (const { w, h, size, complete, modified } of legacy.all()) {
      changed.add(String(w))
      removeChunks.run(w, h)
      for (let start = 0; start < Number(size); start += 1024 ** 2) {
        const part = read.get(start + 1, w, h)!.part as Uint8Array
        for (let i = 0; i < part.length; i += chunkSize)
          append.run(w, h, start + i, part.subarray(i, i + chunkSize))
      }
      saveFile.run(w, h, size, complete, modified)
    }
    sql.exec('DELETE FROM files WHERE complete=0')
    // 1.1.0 does not maintain reference counts. Rebuild only where it wrote.
    const reset = sql.prepare('UPDATE attachments SET refs=0 WHERE w=?')
    const docs = sql.prepare('SELECT v FROM docs WHERE w=?')
    for (const w of changed) {
      if (!reset.run(w).changes) continue
      for (const { v } of docs.iterate(w))
        for (const h of references(JSON.parse(String(v)))) link.run(1, w, h)
    }
  }

  const counts = new Map<string, Usage>()
  const version = sql.prepare('PRAGMA data_version')
  const dataVersion = () => Number(version.get()!.data_version)
  let knownVersion: number | undefined
  // Check under the write lock. Commit conversions separately so a refused first write
  // cannot roll them back or invalidate the initial recount.
  function begin() {
    for (;;) {
      sql.exec('BEGIN IMMEDIATE')
      try {
        const current = dataVersion()
        if (current === knownVersion) return
        upgrade()
        sql.exec('COMMIT')
        knownVersion = current
        counts.clear()
      } catch (error) {
        sql.exec('ROLLBACK')
        throw error
      }
    }
  }
  function refresh() {
    if (knownVersion === dataVersion()) return
    begin()
    sql.exec('COMMIT')
  }
  try {
    refresh()
  } catch (error) {
    sql.close()
    throw error
  }

  const recount = sql.prepare(`SELECT
    (SELECT coalesce(sum(size),0) FROM attachments WHERE w=?)+
    (SELECT coalesce(sum(length(cast(v AS blob))+length(t)+length(k)+32),0) FROM docs WHERE w=?) AS live,
    (SELECT coalesce(sum(length(digest)+length(id)+32),0) FROM acks WHERE w=?) AS receipts`)
  const oldest = sql.prepare(`DELETE FROM acks WHERE rowid=(
    SELECT rowid FROM acks WHERE w=? ORDER BY created,rowid LIMIT 1
  ) RETURNING length(digest)+length(id)+32 AS bytes`)
  function atomic<T>(w: string, write: (size: Usage) => T) {
    begin()
    try {
      let previous = counts.get(w)
      if (!previous) {
        const row = recount.get(w, w, w)!
        previous = { live: Number(row.live), receipts: Number(row.receipts) }
        // Eviction only costs a recount the next time this workspace is used.
        if (counts.size >= 10000) counts.delete(counts.keys().next().value!)
        counts.set(w, previous)
      }
      const size = { ...previous }
      const result = write(size)
      if (
        size.live + size.receipts > quota &&
        (size.live > previous.live || size.receipts > previous.receipts)
      ) {
        collect(w, size, Date.now() - day)
        // A workspace can start over a lowered quota. Still accept what does not add to it.
        check(size.live <= Math.max(quota, previous.live), 507)
        while (size.live + size.receipts > quota && size.receipts > 0)
          size.receipts -= Number(oldest.get(w)!.bytes)
      }
      sql.exec('COMMIT')
      counts.set(w, size)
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
  const receipt = sql.prepare('SELECT digest,rev FROM acks WHERE w=? AND u=? AND id=?')
  // Both compaction and quota eviction advance this mark under the deleting transaction.
  const discarded = sql.prepare('SELECT rev FROM discarded WHERE w=?')
  const stat = sql.prepare('SELECT size,complete FROM attachments WHERE w=? AND h=?')
  const allocate = sql.prepare('INSERT INTO log(w) VALUES(?)')
  const clearLog = sql.prepare('DELETE FROM log WHERE w=?')
  const floor = sql.prepare('INSERT OR REPLACE INTO floors VALUES(?,?)')
  const put = sql.prepare('INSERT OR REPLACE INTO docs VALUES(?,?,?,?,?)')
  // SQLite length(TEXT) counts code points up to the first NUL.
  const length = (s: string) => Array.from(s.split('\0', 1)[0]).length
  function push(w: string, u: string, op: Operation, size: Usage) {
    check(op && typeof op === 'object')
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
      (typeof key === 'string' || Number.isFinite(key)) &&
        k.length <= 1024 &&
        Number.isSafeInteger(revision) &&
        revision >= 0,
    )
    check(value === null || (value && typeof value === 'object' && !Array.isArray(value)))
    const saved = receipt.get(w, u, id)
    if (saved) {
      check(fingerprint(op).equals(saved.digest as Uint8Array), 409)
      return { id, remote: { table, key, value, revision: Number(saved.rev) } }
    }
    const current = find.get(w, table, k)
    if ((current?.rev ?? 0) !== revision)
      return {
        id,
        conflict: true,
        discardedThrough: discarded.get(w)?.rev,
        remote: current ? document(current) : { key, table, value: null, revision: 0 },
      }
    if (current && String(current.v).includes('"$attachment"'))
      for (const h of references(JSON.parse(String(current.v)))) link.run(-1, w, h)
    for (const h of references(value)) check(link.run(1, w, h).changes, 409)
    const v = JSON.stringify(value)
    const rev = Number(allocate.run(w).lastInsertRowid)
    put.run(w, table, k, v, rev)
    size.live +=
      Buffer.byteLength(v) +
      (current ? -Buffer.byteLength(String(current.v)) : length(table) + length(k) + 32)
    const digest = fingerprint(op)
    saveReceipt.run(w, u, id, digest, rev, Date.now())
    size.receipts += digest.length + length(id) + 32
    return { id, remote: { table, key, value, revision: rev } }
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
    return atomic(w, (size) => {
      const removed = sql.prepare(`DELETE FROM acks WHERE w=? AND created<=?
        RETURNING length(digest)+length(id)+32 AS bytes`)
      for (const row of removed.iterate(w, Date.now() - retention)) size.receipts -= Number(row.bytes)
      return revisionOf(w)
    })
  }
  function remove(w: string, h: string) {
    removeChunks.run(w, h)
    sql.prepare('DELETE FROM attachments WHERE w=? AND h=?').run(w, h)
    sql.prepare('DELETE FROM files WHERE w=? AND h=?').run(w, h)
  }
  function collect(w: string, size: Usage, before: number) {
    const candidates = sql
      .prepare('SELECT h,size FROM attachments WHERE w=? AND refs=0 AND modified<?')
      .all(w, before)
    for (const row of candidates) {
      remove(w, String(row.h))
      size.live -= Number(row.size)
    }
    return candidates.length
  }
  function cleanup(w: string, before = Date.now() - day) {
    return atomic(w, (size) => collect(w, size, before))
  }

  const parts = sql.prepare(
    'SELECT start,data FROM chunks WHERE w=? AND h=? AND start>=? ORDER BY start',
  )
  const containing = sql.prepare(
    'SELECT max(start) AS start FROM chunks WHERE w=? AND h=? AND start<=?',
  )
  function file(w: string, action: string, b: any, usage?: Usage) {
    const h = b.hash
    check(typeof h === 'string' && /^[0-9a-f]{64}$/.test(h))
    const row = stat.get(w, h)
    const offset = Number(row?.size ?? 0)
    if (action === 'stat') return { offset, complete: !!row?.complete }
    if (action === 'download') {
      check(row?.complete, 404)
      check(Number.isSafeInteger(b.offset) && b.offset >= 0 && b.offset <= offset)
      const data = Buffer.alloc(Math.min(chunkSize, offset - b.offset))
      let written = 0
      if (data.length) {
        const start = containing.get(w, h, b.offset)!.start
        for (const part of parts.iterate(w, h, start)) {
          const bytes = part.data as Uint8Array
          const from = Math.max(0, b.offset - Number(part.start))
          const slice = bytes.subarray(from, from + data.length - written)
          data.set(slice, written)
          written += slice.length
          if (written === data.length) break
        }
      }
      check(written === data.length, 500)
      return { data: data.toString('base64'), size: offset }
    }
    check(usage && typeof b.data === 'string' && b.data.length <= 87384)
    if (row?.complete || b.offset !== offset) return { offset, complete: !!row?.complete }
    const chunk = Buffer.from(b.data, 'base64'),
      size = offset + chunk.length
    check(size <= fileLimit, 413)
    check(chunk.length || b.end)
    if (chunk.length) append.run(w, h, offset, chunk)
    if (b.end) {
      const digest = createHash('sha256')
      for (const part of parts.iterate(w, h, 0)) digest.update(part.data as Uint8Array)
      if (digest.digest('hex') !== h) {
        remove(w, h)
        usage.live -= offset
        return { corrupt: true }
      }
    }
    saveFile.run(w, h, size, Number(!!b.end), Date.now())
    usage.live += chunk.length
    return { offset: size, complete: !!b.end }
  }
  const rows = sql.prepare('SELECT * FROM docs WHERE w=? AND rev>? ORDER BY rev')
  function pull(w: string, cursor: number, limit?: number) {
    check(Number.isSafeInteger(cursor) && cursor >= 0)
    check(limit === undefined || (Number.isSafeInteger(limit) && limit > 0))
    const count = Math.min(limit ?? batch, pageRows)
    const changes: Remote[] = []
    let bytes = 0,
      more = false
    for (const row of rows.iterate(w, cursor)) {
      const next = document(row)
      bytes += Buffer.byteLength(JSON.stringify(next)) + Number(changes.length > 0)
      const envelope = JSON.stringify({ changes: [], cursor: next.revision, more: false }).length
      if (changes.length && bytes + envelope > pageBytes) {
        more = true
        break
      }
      changes.push(next)
      cursor = next.revision
      if (changes.length >= count || bytes + envelope >= pageBytes) {
        more = revisionOf(w) > cursor
        break
      }
    }
    return { changes, cursor, more }
  }
  const sweep = setInterval(() => {
    const cutoff = Date.now() - 60000
    for (const [id, rate] of requests) if (rate.at <= cutoff) requests.delete(id)
  }, 60000)
  sweep.unref()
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
    let error: unknown
    served++
    res.once('finish', () =>
      options.log?.({
        ms: Date.now() - start,
        status: res.statusCode,
        ...(res.statusCode === 500 && { error }),
        action: [
          'session',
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
      const { origin } = req.headers
      const { cors } = options
      res.setHeader('Vary', 'Origin')
      if (
        origin &&
        (typeof cors === 'function' ? await cors(origin) : Array.isArray(cors) && cors.includes(origin))
      ) {
        res.setHeader('Access-Control-Allow-Origin', origin)
        if (req.method === 'OPTIONS') {
          res.setHeader('Access-Control-Allow-Methods', 'POST, GET')
          res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
          res.setHeader('Access-Control-Max-Age', '600')
          res.writeHead(204).end()
          return
        }
      }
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
      if (action !== 'session') {
        const now = Date.now()
        let rate = requests.get(user.id)
        if (!rate || now - rate.at >= 60000) {
          rate = { at: now, count: 0 }
          requests.set(user.id, rate)
        }
        check(++rate.count <= (options.requestsPerMinute ?? 2400), 429)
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
      let body
      try {
        body = JSON.parse(Buffer.concat(parts).toString() || '{}')
      } catch {
        check(false)
      }
      check(body && typeof body === 'object' && !Array.isArray(body))
      if (action === 'session') {
        reply({
          id: user.id,
          role: user.role,
          revision: latest(sql),
          histories: restores,
          maxBatch: batch,
          compactReceipts: true,
        })
        return
      }
      if (action === 'events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
        streams.set(res, w)
        res.write('event: ready\nid: ' + revisionOf(w) + '\ndata: ready\n\n')
        const timer = setTimeout(() => res.end(), 25000)
        res.on('close', () => {
          clearTimeout(timer)
          streams.delete(res)
        })
        return
      }
      // An in-flight cycle may reconnect to a restored instance with reused revisions.
      // Legacy clients omit history. New clients restart from session on the next flush.
      if (action === 'pull' || action === 'push')
        check(body.history === undefined || body.history === history, 412)
      if (action === 'pull') {
        reply(pull(w, body.cursor ?? 0, body.limit))
        return
      }
      if (action === 'stat' || action === 'download') {
        refresh()
        reply(file(w, action, body))
        return
      }
      check(user.role !== 'reader', 403)
      if (action === 'push') {
        check(Array.isArray(body.operations))
        check(body.operations.length <= batch, 413)
        let changed = 0,
          previous = 0
        const results = atomic(w, (size) => {
          previous = revisionOf(w)
          const results = body.operations.map((op: Operation) => push(w, user.id, op, size))
          // Use the same AUTOINCREMENT counter as 1.1.0. Its pull needs a snapshot
          // below this floor because these revisions only live in docs.
          if (clearLog.run(w).changes) {
            changed = revisionOf(w)
            floor.run(w, changed)
          }
          return results
        })
        // A client that already has everything up to `previous` need not pull its own rows.
        reply({ results, compactReceipts: true, previous })
        if (changed)
          for (const [stream, workspace] of streams)
            if (w === workspace) stream.write('id: ' + changed + '\ndata: change\n\n')
        return
      }
      if (action === 'upload') {
        const result = atomic(w, (size) => file(w, action, body, size))
        check(!result.corrupt, 422)
        reply(result)
        return
      }
      check(user.role === 'owner', 403)
      if (action === 'compact') reply({ cursor: compact(w) })
      else if (action === 'cleanup') reply({ removed: cleanup(w) })
      else if (action === 'metrics')
        reply({ requests: served, errors, bytes: atomic(w, (size) => size.live + size.receipts) })
      else reply({}, 404)
    } catch (e) {
      errors++
      const status = (e as any)?.status ?? 500
      error = e
      if (!res.headersSent) reply({ error: status }, status)
    }
  }
  // A request that fails unexpectedly loses its own connection, not the whole process.
  const server = createServer((req, res) => void handle(req, res).catch(() => res.destroy()))
  function stopListening() {
    return new Promise<void>((resolve) => server.close(() => resolve()))
  }
  return {
    server,
    handle,
    compact,
    cleanup,
    backup(path: string) {
      sql.prepare('VACUUM INTO ?').run(path)
    },
    async listen(port = 0, host = '127.0.0.1') {
      for (let attempt = 0; attempt < maxListenAttempts; attempt++) {
        server.listen(port, host)
        await once(server, 'listening')
        const { port: assigned } = server.address() as AddressInfo
        if (port !== 0 || !blockedPorts.has(assigned)) return 'http://' + host + ':' + assigned
        // Stop accepting connections before the event loop can dispatch any requests.
        await stopListening()
      }
      throw Error(`Could not get a port allowed by Fetch after ${maxListenAttempts} attempts`)
    },
    async close() {
      clearInterval(sweep)
      for (const res of streams.keys()) res.end()
      if (server.listening) await stopListening()
      sql.close()
    },
  }
}
