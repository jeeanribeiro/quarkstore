import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { createHash, randomBytes } from 'node:crypto'
import type { Document, Operation, Remote } from './index.js'
import { visible, type Access, type Grants } from './rules.js'

type Awaitable<T> = T | Promise<T>
export type Principal = {
  id: string
  role: 'owner' | 'editor' | 'reader'
  // The values this user may read in the fields named by the `read` rule of a table.
  read?: Grants
}
export type Write<P extends Principal = Principal> = {
  user: P
  table: string
  key: string | number
  // The new version of the row, or null to delete it.
  value: Document
  // The version on the server, or null if there is none.
  current: Document
}
export type Rules<P extends Principal = Principal> = {
  // One or more fields. A user reads the rows where one of them has a value from their `read`.
  read?: string | readonly string[]
  // Runs inside the transaction for every write. Return false to refuse it.
  write?: (change: Write<P>) => boolean
}
export type ServiceOptions<P extends Principal = Principal> = {
  authorize: (token: string, workspace: string) => P | undefined | Promise<P | undefined>
  // The tables that clients can use. Leave it out to accept any table, readable by the whole workspace.
  tables?: Record<string, Rules<P>>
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
export type History = { id: string; revision: number }
export type Pull = { cursor?: number; limit?: number; history?: string; only?: Grants }
export type Result = {
  id: string
  remote: Remote
  conflict?: boolean
  // Why the server did not accept the write. The client keeps it for review.
  refused?: string
  // Another edit of the device can still make it possible.
  again?: boolean
  discardedThrough?: number
}
export type Store<P extends Principal> = {
  health(): unknown
  // With `deleteLast`, a client that needs many batches sends its deletions after everything else.
  session(w: string): Awaitable<{ revision: number; histories: History[]; deleteLast?: boolean }>
  head(w: string): Awaitable<number>
  pull(
    w: string,
    user: P,
    request: Pull,
  ): Awaitable<{ changes: Remote[]; cursor: number; more: boolean }>
  // `revision` is the latest one if the batch changed something.
  push(
    w: string,
    user: P,
    operations: Operation[],
    history?: string,
  ): Awaitable<{ results: Result[]; previous: number; revision?: number }>
  file(w: string, action: string, body: any): Awaitable<any>
  compact(w: string): Awaitable<number>
  cleanup(w: string): Awaitable<number>
  bytes(w: string): Awaitable<number>
}

const rejected = 'Request rejected'
export function check(condition: unknown, status = 400, message = rejected): asserts condition {
  if (!condition) throw Object.assign(Error(message), { status })
}
export const full = 'The workspace has no space left'
export const longKey = 'The key of a row is too long'
export const day = 86400000
export const chunkSize = 65536
export const limits = (options: ServiceOptions<any>) => ({
  batch: options.maxBatch ?? 500,
  pageRows: options.maxPullRows ?? 1000,
  pageBytes: options.maxPullBytes ?? 1024 ** 2,
  fileLimit: options.maxAttachment ?? 32 * 1024 ** 2,
  quota: options.maxStorage ?? 512 * 1024 ** 2,
  retention: options.receiptRetentionMs ?? 42 * day,
})

// Object key order and the base revision can change between attempts.
export function fingerprint({ table, key, value }: Remote) {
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
export function validate(op: Operation) {
  check(op && typeof op === 'object')
  const { id, table, key, value, revision } = op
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
      Number.isSafeInteger(revision) &&
      revision >= 0,
  )
  // The device keeps this row and sends the others.
  check(JSON.stringify(key).length <= 1024, 413, longKey)
  check(value === null || (value && typeof value === 'object' && !Array.isArray(value)))
}
export function references(value: any, set = new Set<string>()) {
  if (value && typeof value === 'object') {
    if (Object.hasOwn(value, '$attachment')) {
      check(typeof value.$attachment === 'string' && /^[a-f0-9]{64}$/.test(value.$attachment))
      set.add(value.$attachment)
    }
    for (const x of Object.values(value)) references(x, set)
  }
  return set
}

export type Rule<P extends Principal> = { read?: readonly string[]; write?: Rules<P>['write'] }
export function rulesOf<P extends Principal>(tables: Record<string, Rules<P>> | undefined) {
  const rules = new Map<string, Rule<P>>(
    Object.entries(tables ?? {}).map(([name, { read, write }]) => [
      name,
      { read: typeof read === 'string' ? [read] : read, write },
    ]),
  )
  const open: Rule<P> = {}
  // Undefined for a table that is not in the list.
  return (table: string) => (tables ? rules.get(table) : open)
}

// Answers an operation without storing it. Undefined means that it can be stored.
export function judge<P extends Principal>(
  op: Operation,
  user: P,
  rule: Rule<P> | undefined,
  receipt: { same: () => boolean; revision: number } | undefined,
  current: { value: Document; revision: number } | undefined,
  discardedThrough?: number,
): Result | undefined {
  const { id, table, key, value, revision } = op
  const answer = (value: Document, revision: number, rest?: Partial<Result>): Result => ({
    id,
    ...rest,
    remote: { table, key, value, revision },
  })
  if (receipt) {
    check(receipt.same(), 409, `The operation ${id} was another change before`)
    // The access of the user can be another one since then.
    return answer(!rule || visible(value, rule.read, user.read) ? value : null, receipt.revision)
  }
  // The server may know this table after its next update. The edit waits on the device until then.
  check(rule, 409, `The server has no table ${table}`)
  const { read, write } = rule
  const stored = current ?? { value: null, revision: 0 }
  // Someone who cannot read a row learns nothing about it.
  if (stored.value && !visible(stored.value, read, user.read))
    return answer(null, 0, { conflict: true, refused: 'read' })
  if (stored.revision !== revision)
    return answer(stored.value, stored.revision, { conflict: true, discardedThrough })
  if (
    (value && !visible(value, read, user.read)) ||
    write?.({ user, table, key, value, current: stored.value }) === false
  )
    return answer(stored.value, stored.revision, { conflict: true, refused: 'write' })
}

// Values that the fields of a read rule had before. It has the shape of a document where each
// field holds a list, so `visible` also tells who could read an earlier version. The fields are
// all those that ever were in a rule of the table. A server records them even while it runs
// without the rule, because a device can come back after that.
export type Former = Record<string, any[]> | true
export function formerly(past: Former, value: any, fields: readonly string[]): Former {
  // Everyone could read it.
  if (past === true) return past
  const next: Record<string, any[]> = {}
  for (const f of fields) next[f] = [...new Set([...(past[f] ?? []), ...[value?.[f] ?? []].flat()])]
  return next
}

// Collects the rows of one reply in revision order.
export function collector<P extends Principal>(
  user: P,
  rule: (table: string) => Rule<P> | undefined,
  { cursor = 0, limit, only }: Pull,
  { batch, pageRows, pageBytes }: ReturnType<typeof limits>,
) {
  check(Number.isSafeInteger(cursor) && cursor >= 0)
  check(limit === undefined || (Number.isSafeInteger(limit) && limit > 0))
  check(
    only === undefined ||
      (only && typeof only === 'object' && Object.values(only).every((v) => Array.isArray(v))),
  )
  const count = Math.min(limit ?? batch, pageRows)
  const changes: Remote[] = []
  let bytes = 0,
    scanned = 0
  // What this user gets of a row: its value, null once it is out of reach, or nothing at all.
  function reveal(table: string, value: Document, former: () => any): Document | undefined {
    const known = rule(table)
    if (!known) return
    const { read } = known
    if (only)
      return read && visible(value, read, only) && visible(value, read, user.read) ? value : undefined
    if (visible(value, read, user.read)) return value
    const past = former()
    return past === true || visible(past, read, user.read) ? null : undefined
  }
  return {
    count,
    changes,
    get cursor() {
      return cursor
    },
    // Returns false once the reply is full. A row that did not fit starts the next one.
    add(row: Remote, former: () => any) {
      const value = reveal(row.table, row.value, former)
      if (value !== undefined) {
        const next = value === row.value ? row : { ...row, value }
        bytes += Buffer.byteLength(JSON.stringify(next)) + Number(changes.length > 0)
        const envelope = JSON.stringify({ changes: [], cursor: row.revision, more: false }).length
        if (changes.length && bytes + envelope > pageBytes) return false
        changes.push(next)
        if (changes.length >= count || bytes + envelope >= pageBytes) {
          cursor = row.revision
          return false
        }
      }
      cursor = row.revision
      // Rows that this user cannot read also take time. Answer before the client gives up.
      return ++scanned < 20000
    },
  }
}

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

const actions = new Set([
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
])
const maxListenAttempts = 16
// https://fetch.spec.whatwg.org/#port-blocking
const blockedPorts = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103,
  104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513,
  514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720,
  1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
])

type Stream = { workspace: string; last: number; write(text: string): void; end(): void }
type Incoming = {
  method?: string
  url: string
  header(name: string): string | undefined
  body: AsyncIterable<Uint8Array>
}
type Reply = {
  status: number
  headers: Record<string, string>
  body?: string
  stream?: Stream
  finished(): void
}

// The protocol over HTTP. A store keeps the rows and decides what each user gets.
export function createService<P extends Principal>(options: ServiceOptions<P>, store: Store<P>) {
  const { batch } = limits(options)
  const rule = rulesOf(options.tables)
  const readRules = Object.fromEntries(
    Object.keys(options.tables ?? {}).flatMap((t) => {
      const { read } = rule(t)!
      return read ? [[t, read]] : []
    }),
  )
  const fields = new Set(Object.values(readRules).flat())
  // Clients compare it with the last one to drop and to fetch rows after a change of access.
  function accessOf(user: P): Access | undefined {
    if (!fields.size) return
    const sorted = (values: readonly (string | number)[]) =>
      [...new Set(values)].sort((a, b) =>
        typeof a === typeof b ? (a < b ? -1 : 1) : typeof a < typeof b ? -1 : 1,
      )
    const grants = Object.fromEntries([...fields].map((f) => [f, sorted(user.read?.[f] ?? [])]))
    const digest = createHash('sha256')
      .update(JSON.stringify([readRules, grants]))
      .digest('base64url')
    return { id: digest.slice(0, 16), rules: readRules, grants }
  }
  // Version 1.1.0 sends no number. It would keep rows after a change of access, and a refused edit
  // would stop everything after it.
  const recent = Object.values(options.tables ?? {}).some((t) => t.read || t.write || 'from' in t)
  const streams = new Set<Stream>(),
    requests = new Map<string, { at: number; count: number }>()
  let served = 0,
    errors = 0
  const sweep = setInterval(() => {
    const cutoff = Date.now() - 60000
    for (const [id, rate] of requests) if (rate.at <= cutoff) requests.delete(id)
  }, 60000)
  sweep.unref()

  function announce(w: string, revision: number) {
    for (const stream of streams)
      if (stream.workspace === w && revision > stream.last) {
        stream.last = revision
        stream.write('id: ' + revision + '\ndata: change\n\n')
      }
  }

  async function act(w: string, action: string, user: P, body: any): Promise<unknown> {
    if (action === 'session') {
      check(!recent || body.version >= 2, 426, 'This server needs version 2 of the client')
      return {
        id: user.id,
        role: user.role,
        ...(await store.session(w)),
        maxBatch: batch,
        compactReceipts: true,
        access: accessOf(user),
      }
    }
    // Access can change between two requests. The client starts again if it is not the one it knows.
    const access = accessOf(user)?.id
    if (action === 'pull') return { ...(await store.pull(w, user, body)), access }
    if (action === 'stat' || action === 'download') return store.file(w, action, body)
    check(user.role !== 'reader', 403)
    if (action === 'push') {
      const { operations, history } = body
      check(Array.isArray(operations))
      check(operations.length <= batch, 413)
      operations.forEach(validate)
      const { results, previous, revision } = await store.push(w, user, operations, history)
      if (revision) announce(w, revision)
      // A client that already has everything up to `previous` need not pull its own rows.
      return { results, compactReceipts: true, previous, access }
    }
    if (action === 'upload') {
      const result = await store.file(w, action, body)
      check(!result.corrupt, 422)
      return result
    }
    check(user.role === 'owner', 403)
    if (action === 'compact') return { cursor: await store.compact(w) }
    if (action === 'cleanup') return { removed: await store.cleanup(w) }
    if (action === 'metrics') return { requests: served, errors, bytes: await store.bytes(w) }
    check(false, 404)
  }

  async function respond(req: Incoming): Promise<Reply> {
    // Anyone can send a target such as // that is not a URL. Answer it like any bad request.
    const url = URL.parse(req.url, 'http://localhost')
    const action = url?.searchParams.get('action') ?? '',
      w = url?.searchParams.get('workspace') ?? ''
    const headers: Record<string, string> = { vary: 'Origin' }
    const start = Date.now()
    let error: unknown
    served++
    const reply = (status: number, data?: unknown, stream?: Stream): Reply => {
      if (data !== undefined || stream) {
        headers['content-type'] = stream ? 'text/event-stream' : 'application/json'
        headers['cache-control'] = 'no-store'
      }
      return {
        status,
        headers,
        stream,
        body: data === undefined ? undefined : JSON.stringify(data),
        finished: () =>
          options.log?.({
            ms: Date.now() - start,
            status,
            ...((status === 500 || status === 409 || status === 507) && { error }),
            action: actions.has(action) ? action : 'other',
          }),
      }
    }
    try {
      const origin = req.header('origin')
      const { cors } = options
      if (
        origin &&
        (typeof cors === 'function' ? await cors(origin) : Array.isArray(cors) && cors.includes(origin))
      ) {
        headers['access-control-allow-origin'] = origin
        if (req.method === 'OPTIONS') {
          headers['access-control-allow-methods'] = 'POST, GET'
          headers['access-control-allow-headers'] = 'Authorization, Content-Type'
          headers['access-control-max-age'] = '600'
          return reply(204)
        }
      }
      check(url)
      if (url.pathname === '/health') return reply(200, { ok: !!(await store.health()) })
      check(url.pathname.endsWith('/v1') && req.method === 'POST' && w && w.length <= 128, 404)
      const header = req.header('authorization')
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
      const parts: Uint8Array[] = [],
        limit = options.maxRequest ?? 2 * 1024 ** 2
      let length = 0
      for await (const chunk of req.body) {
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
      if (action !== 'events') return reply(200, await act(w, action, user, body))
      // Listen before reading the revision, so a change in between is not missed.
      const early: string[] = []
      const stream: Stream = {
        workspace: w,
        last: 0,
        write: (text) => void early.push(text),
        end() {},
      }
      streams.add(stream)
      try {
        const revision = await store.head(w)
        early.unshift('event: ready\nid: ' + revision + '\ndata: ready\n\n')
        stream.last = Math.max(stream.last, revision)
      } catch (e) {
        streams.delete(stream)
        throw e
      }
      const result = reply(200, undefined, stream)
      return { ...result, body: early.join('') }
    } catch (e) {
      errors++
      const status = (e as any)?.status ?? 500
      error = e
      const { message } = e as Error
      return reply(status, {
        error: status,
        ...(status !== 500 && message !== rejected && { message }),
      })
    }
  }

  // Connects a stream to its response. Returns what to call when the client leaves.
  function attach(stream: Stream, write: Stream['write'], end: Stream['end']) {
    Object.assign(stream, { write, end })
    const timer = setTimeout(end, 25000)
    return () => {
      clearTimeout(timer)
      streams.delete(stream)
    }
  }
  async function handle(req: IncomingMessage, res: ServerResponse) {
    const { status, headers, body, stream, finished } = await respond({
      method: req.method,
      url: req.url ?? '/',
      header: (name) => req.headers[name] as string | undefined,
      body: req,
    })
    res.once('finish', finished)
    res.writeHead(status, headers)
    if (!stream) return void res.end(body)
    const closed = attach(
      stream,
      (text) => res.write(text),
      () => res.end(),
    )
    res.on('close', closed)
    // The client can leave while the revision was being read.
    if (res.destroyed) return closed()
    res.write(body)
  }
  // For frameworks and runtimes with the Request and Response of the web platform.
  async function fetch(request: Request): Promise<Response> {
    const { body: input, headers: sent, method, url } = request
    const { status, headers, body, stream, finished } = await respond({
      method,
      url,
      header: (name) => sent.get(name) ?? undefined,
      body: (input ?? []) as unknown as AsyncIterable<Uint8Array>,
    })
    if (!stream) {
      finished()
      return new Response(body, { status, headers })
    }
    const encoder = new TextEncoder()
    let closed: () => void
    const events = new ReadableStream<Uint8Array>({
      start(controller) {
        const write = (text: string) => controller.enqueue(encoder.encode(text))
        closed = attach(stream, write, () => {
          closed()
          finished()
          controller.close()
        })
        write(body!)
      },
      cancel() {
        closed()
        finished()
      },
    })
    return new Response(events, { status, headers })
  }

  // A request that fails unexpectedly loses its own connection, not the whole process.
  const server = createServer((req, res) => void handle(req, res).catch(() => res.destroy()))
  function stopListening() {
    return new Promise<void>((resolve) => server.close(() => resolve()))
  }
  return {
    announce,
    // Workspaces with a client that waits for changes.
    watched: () => new Set(Array.from(streams, (s) => s.workspace)),
    server,
    handle,
    fetch,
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
      for (const stream of [...streams]) stream.end()
      if (server.listening) await stopListening()
    },
  }
}
