import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, constants } from 'node:fs'
import type { Operation, Remote } from './index.js'
import {
  check,
  chunkSize,
  collector,
  createService,
  day,
  full,
  fingerprint,
  formerly,
  judge,
  limits,
  references,
  rulesOf,
  type History,
  type Principal,
  type Pull,
  type Result,
  type ServiceOptions,
} from './service.js'
export { demoCredentials } from './service.js'
export type { Principal, Rules, Write } from './service.js'
export type { Grants } from './rules.js'
export type ServerOptions<P extends Principal = Principal> = ServiceOptions<P> & { file: string }

type Usage = { live: number; receipts: number }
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
export function createSyncServer<P extends Principal>(options: ServerOptions<P>) {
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
 CREATE TABLE IF NOT EXISTS former(w TEXT,t TEXT,k TEXT,v TEXT,PRIMARY KEY(w,t,k));
 CREATE TABLE IF NOT EXISTS rules(t TEXT PRIMARY KEY,fields TEXT);
 `)
  // Restores require an offline server. The history is immutable for this instance.
  const restores = histories(sql).all() as unknown as History[]
  const history = restores.at(-1)!.id
  const bounds = limits(options),
    { fileLimit, quota, retention } = bounds
  const rule = rulesOf(options.tables)
  const head = sql.prepare('SELECT max(rev) AS rev FROM docs WHERE w=?')
  const revisionOf = (w: string) => Number(head.get(w)?.rev ?? 0)
  const saveReceipt = sql.prepare('INSERT OR REPLACE INTO acks VALUES(?,?,?,?,?,?)')
  const saveFile = sql.prepare(
    'INSERT OR REPLACE INTO attachments(w,h,size,complete,modified) VALUES(?,?,?,?,?)',
  )
  const link = sql.prepare('UPDATE attachments SET refs=refs+? WHERE w=? AND h=? AND complete=1')
  const append = sql.prepare('INSERT INTO chunks VALUES(?,?,?,?)')
  const removeChunks = sql.prepare('DELETE FROM chunks WHERE w=? AND h=?')
  const recorded = new Map<string, string[]>()

  // 1.1.0 reads receipts verbatim and inserts without column names. Leave its tables intact.
  function upgrade() {
    const changed = new Set<string>()
    const floors = sql.prepare(
      'INSERT OR REPLACE INTO floors SELECT w,max(rev) FROM log GROUP BY w RETURNING w',
    )
    for (const { w } of floors.iterate()) changed.add(String(w))
    // It has no rules, so the whole workspace could read the rows that it changed.
    sql.exec(`INSERT OR REPLACE INTO former
      SELECT DISTINCT w,t,k,'true' FROM log WHERE t IN (SELECT t FROM rules)`)
    sql.exec('DELETE FROM log')
    recorded.clear()
    for (const { t, fields } of sql.prepare('SELECT * FROM rules').iterate())
      recorded.set(String(t), JSON.parse(String(fields)))
    for (const table of Object.keys(options.tables ?? {})) {
      const known = recorded.get(table) ?? [],
        fields = [...new Set([...known, ...(rule(table)!.read ?? [])])]
      if (fields.length === known.length) continue
      recorded.set(table, fields)
      sql.prepare('INSERT OR REPLACE INTO rules VALUES(?,?)').run(table, JSON.stringify(fields))
    }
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
    (SELECT coalesce(sum(length(cast(v AS blob))+length(t)+length(k)+32),0) FROM docs WHERE w=?)+
    (SELECT coalesce(sum(length(cast(v AS blob))),0) FROM former WHERE w=?) AS live,
    (SELECT coalesce(sum(length(digest)+length(id)+32),0) FROM acks WHERE w=?) AS receipts`)
  const oldest = sql.prepare(`DELETE FROM acks WHERE rowid=(
    SELECT rowid FROM acks WHERE w=? ORDER BY created,rowid LIMIT 1
  ) RETURNING length(digest)+length(id)+32 AS bytes`)
  function atomic<T>(w: string, write: (size: Usage) => T) {
    begin()
    try {
      let previous = counts.get(w)
      if (!previous) {
        const row = recount.get(w, w, w, w)!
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
        check(size.live <= Math.max(quota, previous.live), 507, full)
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
  const former = sql.prepare('SELECT v FROM former WHERE w=? AND t=? AND k=?')
  const remember = sql.prepare('INSERT OR REPLACE INTO former VALUES(?,?,?,?)')
  // SQLite length(TEXT) counts code points up to the first NUL.
  const length = (s: string) => Array.from(s.split('\0', 1)[0]).length
  function push(w: string, user: P, op: Operation, size: Usage): Result {
    const { id, table, key, value } = op,
      u = user.id,
      k = JSON.stringify(key)
    const saved = receipt.get(w, u, id)
    const current = find.get(w, table, k)
    const previous = current && document(current)
    const answer = judge(
      op,
      user,
      rule(table),
      saved && {
        same: () => fingerprint(op).equals(saved.digest as Uint8Array),
        revision: Number(saved.rev),
      },
      previous,
      discarded.get(w)?.rev as number | undefined,
    )
    if (answer) return answer
    if (current && String(current.v).includes('"$attachment"'))
      for (const h of references(previous!.value)) link.run(-1, w, h)
    for (const h of references(value))
      check(link.run(1, w, h).changes, 409, 'Upload the attachments of a row first')
    const v = JSON.stringify(value)
    const rev = Number(allocate.run(w).lastInsertRowid)
    put.run(w, table, k, v, rev)
    const fields = recorded.get(table)
    if (fields && previous?.value) {
      const known = String(former.get(w, table, k)?.v ?? '')
      const past = JSON.stringify(formerly(JSON.parse(known || '{}'), previous.value, fields))
      remember.run(w, table, k, past)
      size.live += Buffer.byteLength(past) - Buffer.byteLength(known)
    }
    size.live +=
      Buffer.byteLength(v) +
      (current ? -Buffer.byteLength(String(current.v)) : length(table) + length(k) + 32)
    const digest = fingerprint(op)
    saveReceipt.run(w, u, id, digest, rev, Date.now())
    size.receipts += digest.length + length(id) + 32
    return { id, remote: { table, key, value, revision: rev } }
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
  function pull(w: string, user: P, request: Pull) {
    const page = collector(user, rule, request, bounds)
    check(request.history === undefined || request.history === history, 412)
    const { changes } = page
    for (const row of rows.iterate(w, page.cursor))
      if (
        !page.add(document(row), () => JSON.parse(String(former.get(w, row.t, row.k)?.v ?? 'null')))
      ) {
        const { cursor } = page
        return { changes, cursor, more: revisionOf(w) > cursor }
      }
    return { changes, cursor: page.cursor, more: false }
  }
  // An in-flight cycle may reconnect to a restored instance with reused revisions.
  // Legacy clients omit history. New clients restart from session on the next flush.
  const {
    announce: _,
    watched: __,
    close,
    ...service
  } = createService(options, {
    health: () => sql.prepare('SELECT 1').get(),
    session: () => ({ revision: latest(sql), histories: restores }),
    head: revisionOf,
    pull,
    push(w, user, operations, known) {
      check(known === undefined || known === history, 412)
      return atomic(w, (size) => {
        const previous = revisionOf(w)
        const results = operations.map((op) => push(w, user, op, size))
        // Use the same AUTOINCREMENT counter as 1.1.0. Its pull needs a snapshot
        // below this floor because these revisions only live in docs.
        const changed = clearLog.run(w).changes > 0
        const revision = changed ? revisionOf(w) : undefined
        if (revision) floor.run(w, revision)
        return { results, previous, revision }
      })
    },
    file(w, action, body) {
      if (action === 'upload') return atomic(w, (size) => file(w, action, body, size))
      refresh()
      return file(w, action, body)
    },
    compact,
    cleanup,
    bytes: (w) => atomic(w, (size) => size.live + size.receipts),
  })
  return {
    ...service,
    compact,
    cleanup,
    backup(path: string) {
      sql.prepare('VACUUM INTO ?').run(path)
    },
    async close() {
      await close()
      sql.close()
    },
  }
}
