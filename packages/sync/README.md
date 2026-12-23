# QuarkStore Sync

[Documentation](https://jeanribeiro.dev/quarkstore/platform/sync) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/sync) · MIT

```sh
npm install @quarkstore/sync @quarkstore/db
```

Keep the databases of several people and devices the same, through a server that you run. Everyone can work offline. Edits to different fields of a row merge, and edits to the same field wait for a person to decide.

- The [Postgres server](#postgres-server) shares tables that your other programs already use.
- The [SQLite server](#sqlite-server) needs one file and no other service.
- [Rules](#who-can-read-and-write) decide who reads and writes each row.

## On the device

Use a separate IndexedDB database for each account and workspace on a device. Call `createSync` on every writing handle, including workers. It installs the local write hook immediately. The application can render local data and accept edits while the first connection is still pending.

```ts
import { createSync } from '@quarkstore/sync'

const sync = createSync(db, {
  endpoint: '/api/sync',
  workspace: 'team',
  userId: 'alice',
  token: async () => getAccessToken(),
  tables: ['tasks'],
})
const unsubscribe = sync.subscribe((status) => console.log(status.state))
void sync.start().catch((error) => console.warn('Initial sync failed', error))
```

`start()` and `flush()` resolve with `undefined` once the server has acknowledged the edits committed to active tables before the call or the client has recorded conflicts for review. This can take another cycle after a lost answer, a reload or a merge. Edits made during the call can remain pending. A failed connection, rejected request, invalid local row or storage error rejects the promise. Automatic retries continue after a failure. Keep the application startup independent of this promise so people can work offline.

## SQLite server

```ts
import { createSyncServer } from '@quarkstore/sync/server'

const server = createSyncServer({
  file: 'team.sqlite',
  authorize: async (token, workspace) => lookupMembership(token, workspace),
})
await server.listen(8787)
```

`authorize` returns an id and a role of owner, editor or reader, or undefined to deny access. Readers fetch records and files. Editors can push and upload. Owners also manage compaction, cleanup and metrics. Run one server instance per SQLite file. Node 22.15 or newer with node:sqlite is recommended.

To try it without code, run `npx --no-install quarkstore-sync` after installing the package. It listens on loopback with a workspace called demo. The CLI prints a temporary one-hour token only for the loopback demonstration. Set QUARK_TOKEN for a fixed owner, QUARK_WORKSPACE for a different workspace and QUARK_DB for a persistent path. HOST and PORT default to 127.0.0.1 and 8787. Use an authenticated TLS reverse proxy for network access.

`server.listen()` and `server.listen(0)` pick a free port and skip ports that browsers and `fetch` refuse. An explicit port is used as given.

## Postgres server

```ts
import pg from 'pg'
import { createSyncServer } from '@quarkstore/sync/postgres'

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
pool.on('error', console.error)

const server = await createSyncServer({
  pool,
  authorize: async (token, workspace) => lookupMembership(token, workspace),
  tables: {
    tasks: {
      from: 'tasks',
      workspace: 'team_id',
      columns: ['id', 'title', 'status', 'assignee_id'],
    },
    drafts: {},
  },
})
await server.listen(8787)
```

Here `tasks` is a table that already exists. Other programs keep using it with SQL, and devices get what they commit. An edit from a device becomes an `UPDATE` of the columns that it changed. `drafts` has no `from`, so the server stores its documents as JSON.

`pool` can be a `Pool` of [pg](https://node-postgres.com), the `sql` function of [postgres](https://github.com/porsager/postgres) or a [PGlite](https://pglite.dev) database. Install the one that you use. It needs Postgres 14 or newer.

| Option of a table | Meaning                                                                                                       |
| ----------------- | ------------------------------------------------------------------------------------------------------------- |
| `from`            | The table, with its schema unless that is `public`                                                            |
| `workspace`       | The column with the workspace of each row, or `{ name: 'acme' }` if one workspace has all of them             |
| `columns`         | What devices get, as a list or as `{ field: 'column' }` for other names. Any other column stays on the server |
| `key`             | The field with the primary key. The default is `id`                                                           |
| `read`, `write`   | The [rules](#who-can-read-and-write) of the table                                                             |

### What to expect

- **The database has the last word.** Its defaults, triggers, generated columns and constraints apply to the edits of devices. What it adds goes back in the same reply. What it refuses becomes a [conflict](#status-and-conflicts) with the name of the constraint, and the other edits still go through.
- **A transaction arrives as its result.** Devices see its changes once it has committed, in the order of the commits.
- **Rows can refer to each other.** The server sorts the edits of a batch and an edit can wait for a later one, so a device can send a comment before its task.
- **A new row leaves missing fields to the defaults of the table.** In an existing row, a field that goes missing becomes `NULL`. An edit with a field that has no column waits on the device until the server lists that column.
- **Dates and times are ISO text.** A `timestamptz` always arrives in UTC. Numbers beyond 2^53 lose digits on the device, so do not use them as keys. Edits of other columns leave such numbers alone.

### What it needs

The first start creates a schema called `quarkstore` with a view of each connected table, adds four triggers to that table and copies its rows. Later starts only check them. A start that has to change a table waits until no open transaction uses it. It gives up its place in the queue every half second, so other programs do not get stuck behind it.

- The role of the server needs `CREATE` on the database and `SELECT`, `INSERT`, `UPDATE`, `DELETE` and `TRIGGER` on the connected tables. Their owner has all of that. Other programs need no new privileges.
- With row-level security, use a role that bypasses it, such as the owner of the table. The rules of Sync decide what each person gets.
- The key needs a unique index, of its own or together with the workspace column, and values that a device can choose, such as a UUID.
- Create an index on the workspace column. The first copy reads one workspace at a time.
- Only ordinary tables can be connected. Partitioned tables, tables with inheritance and views are refused.

Each connected row has a second copy as JSON, and every write to the table also updates that copy. On a local Postgres 17 with 100,000 rows in 100 workspaces, an `UPDATE` of one row took 0.6 ms instead of 0.1 (median of 50) and one `UPDATE` of every row took 2.2 to 2.4 seconds instead of 0.2 (two runs). The first start took 1.1 seconds. Those numbers come from one Windows computer without `fsync`. Measure with your own data before connecting a table that programs rewrite in bulk.

### Day to day

- **Migrations.** To review the changes to your database first, print `schema({ tables })`, run it with your migration tool and start the server with `setup: false`. The SQL can run again at any time. If another role runs it, then grant the role of the server `USAGE` on the new schema and all privileges on its tables, views and sequences, every time. `schema` and `disconnect` are exports of `@quarkstore/sync/postgres`.
- **Changing columns.** Columns that devices do not get can change at any time. A new list of `columns` takes effect at the next start and updates the devices. Postgres refuses to drop a connected column or to change its type, because the view uses it. Take it out of `columns` and start the server first, or disconnect the table. After you rename a connected column, other programs can keep writing, and the server needs the new name at its next start.
- **Disconnecting a table.** Run the SQL of `disconnect('tasks', 'tasks')`, with the name in `tables` and the `from` of the table. The rows stay in the table and on the devices. When you connect it again, the server compares every row.
- **Changes without triggers.** After a replica role or `DISABLE TRIGGER`, call `await server.refresh('tasks')`. It compares every row and sends the differences.
- **Stricter isolation levels.** A transaction with `REPEATABLE READ` or `SERIALIZABLE` can fail with error 40001 at its commit if someone else changed the same row in the meantime. Run it again, as programs that use these levels already have to. If it used `TRUNCATE`, call `refresh` afterwards, because it can miss rows that others added at the same time.
- **Backups.** After restoring one, run `SELECT quarkstore.restored()` once. Devices then send back what the backup does not contain. See [backups](#backup-and-server-versions) for the details.
- **Several servers.** They can share a database. Each hears from the others through `LISTEN` and `NOTIFY`, on one connection of the pool.
- **Poolers.** Set `listen: false` behind a pooler that shares connections between transactions, such as PgBouncer in transaction mode, and if programs use prepared transactions. The server then looks for changes every two seconds while devices are connected.
- **Limits.** Rows whose workspace is longer than 512 bytes or whose key is longer than 2,000 bytes stay out. Names in `tables` have up to 32 letters, digits, hyphens and underscores.

## Who can read and write

Without `tables`, everyone in a workspace reads all of its rows and editors write them. With `tables`, clients can use the listed tables only. Both servers accept the same rules.

```ts
const server = createSyncServer({
  file: 'team.sqlite',
  authorize: async (token, workspace) => {
    const user = await lookupMembership(token, workspace)
    if (!user) return undefined
    return { id: user.id, role: user.role, read: { project: user.projects, assignee: [user.id] } }
  },
  tables: {
    tasks: {
      read: ['project', 'assignee'],
      write: ({ user, value, current }) =>
        user.role === 'owner' || (value !== null && current?.locked !== true),
    },
    labels: {},
  },
})
```

**`read` names fields.** A person gets the rows where at least one of these fields has a value from their own `read`, which `authorize` returns. Here those are the tasks of their projects and the tasks assigned to them. A field that holds a list shares the row with everyone who has one of its values. The values need the type of the field, so an integer column needs numbers. A number beyond 2^53 − 1 never matches, because JavaScript cannot tell it from its neighbors.

**`write` decides each change.** It runs inside the transaction and gets the user, the table, the key, the new `value` and the `current` version on the server. `value` is `null` for a deletion and `current` is `null` for a new row. Return `false` to refuse. The function must be synchronous. Load what it needs in `authorize` and keep it in the returned object.

People can only write rows that they can read, both before and after the change. Someone who guesses the key of another row is refused and does not get its contents.

When access changes, the next synchronization follows. Someone who joins a project downloads the rows of that project only. Someone who leaves it loses them. An edit that was still waiting for one of those rows stays on the device as a conflict. The same happens to one row that moves to another project.

You can change the rules at any time. The server remembers the values of every field that was ever in a `read` rule of a table, even while it runs without that rule, so devices always learn what to remove.

A server with rules or connected tables answers clients from 1.1.0 with HTTP 426, because they would keep rows that a person may no longer read. Their edits wait on the device until the app is updated.

## In a web framework

`server.fetch` takes a `Request` and returns a `Response`, for Next.js, Hono, Bun and similar. `server.handle(req, res)` is for Express and `node:http`.

```ts
// app/api/sync/v1/route.ts, for a client with endpoint: '/api/sync'
export const POST = (request: Request) => server.fetch(request)
```

An event stream stays open for up to 25 seconds, then the client connects again. If your host cannot keep responses open, set `events: false` on the client. It then looks for changes every 30 seconds, or as often as `interval` says, and right after each local edit.

## Adding sync and changing configuration

On startup, a writer compares local keys with saved bases, pending edits and conflicts in a read-only transaction per table. It queues untracked rows in small batches. Each write transaction reads the batch's key range again to check that the rows still exist and are still untracked. This picks up rows created before sync was installed or through a handle without a hook. A reader skips this step. An equal server document settles silently. Other versions merge or become conflicts.

An invalid existing row stays local. The client sends the valid rows and pulls other changes before `start()` rejects with the table, key and field path. Later cycles continue syncing the other rows. Fix the row through a synchronized handle to queue it immediately. The next `start()` checks untracked rows again.

This check also runs on the first manual flush. It does not run on every poll. Direct IndexedDB writes and handles without the hook cannot record changes to previously synchronized rows or deletions. Make those edits through a synchronized handle.

The local binding protects the workspace and account. The authenticated user must match the saved principal and any supplied `userId`. You can start supplying a matching `userId`, move the endpoint or change `tables`. Dispose the old client before creating another on the same handle. Tabs with different table lists can overlap during an update. Adding a table rewinds the pull cursor to include earlier changes. Saved revisions prevent rewriting current rows. Removing a table pauses its queued edits until it returns. The pending count includes paused edits. Browser storage remains accessible to scripts on the same origin.

## Offline operations

Updates and their pending intents share one transaction. Unsent edits to a key coalesce. Before sending a request the client records the exact operation and the latest server revision it knows. If the request or reply is lost, the client replays the same ID, value and base revision before sending a later edit or merging a pull for that row. A matching document confirms the write. Fields that still match the sent value keep any newer local edit. When the server can rule out having accepted the first attempt, disjoint changes merge as usual.

Compaction can expire receipts after the retention period. Quota pressure can evict them immediately. A server rolled back to 1.1.0 also cannot see receipts stored by this version. If a retry then conflicts and the original outcome is uncertain, the client tries the merge twice, once from the original base and once from the sent value. It applies the result only if both merges succeed and agree. Otherwise it keeps the local and remote versions for review. This protects edits that reverted a field, deletions and re-created rows. The conflict lists the disputed field paths or `$` for a whole-document conflict.

Each cycle takes the pending keys once, sends each row at most once and then pulls. The server reports whether anyone else wrote before a push. If nobody did, the cycle ends there without downloading its own rows again. Each pull page commits together and produces at most one local notification. Empty pages with an unchanged cursor cause no write. Snapshot pulls advance the cursor only on the final page.

The queue keeps the latest edit at the key used by 1.1.0. If you go back to that client, use the last saved configuration. After a lost reply followed by another edit, 1.1.0 can still ask you to resolve a conflict between your own versions. Review the local version before choosing.

Use immutable plain JSON documents with string or finite numeric primary keys. Object properties set to `undefined` stay local and count as absent in replication. Arrays must have a JSON value at every position. Errors identify the table, key, field path and unsupported value. The same rules apply to documents passed to `resolve()`. Store timestamps as numbers and files as attachment references. Use `bulkDelete` instead of `clear` on replicated tables.

Automatic cycles start at least 250 ms apart. Time spent syncing counts toward that interval. Local writes and server hints can bring a poll forward without postponing an earlier cycle. After a failure the retry limit starts at 500 ms and doubles up to one minute. Each attempt waits a random time between half the current limit and the full limit. Writes and hints cannot shorten that delay.

Calling `start()` or `flush()` bypasses both waits. Calling `flush()` during a cycle waits for one more full cycle. Coming back online or returning to a visible page bypasses the retry delay and requests a single automatic cycle. Set `automatic: false` for manual replication and call `flush()` to send later edits or retry. `stop()` cancels the current cycle and pauses scheduled work. `dispose()` also removes the write hook. Keep the hook installed while editing offline.

### Several tabs

With Web Locks, visible tabs on the same origin share the 250 ms interval per database and one event stream. A tab that becomes hidden releases its turn immediately. Hidden tabs defer automatic work while a visible client syncs the same tables. When all tabs are hidden, the writing tab can send its edits on its next background wake-up. Browser timer limits can delay that wake-up. Explicit calls in any tab can run as soon as the current cycle finishes.

Tabs see committed changes through the database. When a push is acknowledged, the client uses `BroadcastChannel` where available to tell other tabs to refresh their pending and conflict counts. Without Web Locks each tab keeps its own interval and opens its own stream.

Failed connections and streams that close in under five seconds retry with randomized exponential delays of up to a minute. After a stream stays open for at least five seconds, the client resets the delay and reconnects immediately when it ends. On connection and on change events, the client compares the server revision with the stored cursor. It checks for changes when the server omits the revision.

### Status and conflicts

Read `getStatus()` or await `stats()` for pending and conflict counts, retries, errors and transfer counters. Resolve a record returned by `await sync.conflicts()` with `await sync.resolve(conflict, 'local')`, `'remote'`, or a complete merged document. A null document represents deletion. Disjoint field edits merge recursively. Arrays and attachments are atomic.

When `alternative` is present, the server may have accepted an earlier push. To help the user review the conflict, compare what the push sent (`alternative`, or `null` for a deletion) with the row before the push (`base`, which can include fields already confirmed by the server after a later local edit).

Later edits to a conflicted row update its local version and wait for resolution. Keep the optional `history` field when passing the conflict to `resolve`. You can omit `alternative`. `resolve` rejects an outdated choice when the history or either version has changed since you read it. Read `conflicts()` again and ask the user to review the latest values.

If a table is paused, include it in the sync configuration again before resolving its conflicts.

A conflict with `refused` is an edit that the server did not accept. The value is `'read'` or `'write'` for the [rules of the table](#who-can-read-and-write), or what a [connected table](#postgres-server) answered: the name of a constraint, the message of a trigger or an error code of Postgres. The device keeps the edit and the server keeps its row. Resolve it with `'remote'` to give the edit up. Changing the row again sends the new version.

A remote row can repeat a value that a unique index already holds for another row on this device. Both stay as they are, and the remote row becomes a conflict whose `fields` name the unique index. Its `local` version is null if the device does not have that row, so choosing `'local'` deletes it everywhere. Resolve it with a document that has another value, or change the other row first and choose `'remote'`.

A remote document can also name a primary key other than the key of its row. The SQLite server stores documents as received, so a writer that bypasses this client can create one. The device keeps what it has under that key and records a conflict whose `fields` include the primary key. Every other row keeps syncing. `resolve` refuses `'remote'` for such a conflict. Choose `'local'`, which deletes the row everywhere when `local` is null, or pass a document that carries the key of its row.

If the server rejects a batch because of a missing attachment or an unknown table (409), a size limit (413) or a storage quota (507), the client retries smaller batches. An edit refused on its own stays in the queue. Other edits and deletions that fit can still go through, and the client pulls remote changes before `flush()` rejects with the server status. After an edit is refused for lack of storage, the rest of that cycle skips edits that cannot need less. Those documents are at least as large, grow at least as much and also create a row if the refused edit did. A long queue on a full workspace then costs a few refused requests, not one per row.

```ts
const attachment = await sync.upload(new Uint8Array(await file.arrayBuffer()))
await db.tasks.put({ ...task, attachment })
const bytes = await sync.download(attachment)
```

Uploads resume by digest and offset. SHA-256 covers the transported bytes. Pass a shared codec as the second argument of upload and download for compressed files. Pass an AbortSignal as the third argument. The application must keep the original bytes for retries and complete the upload before submitting a reference.

### Large queues and slow connections

A cycle starts with 32 operations per push and 128 rows per pull. While this device stores each batch in under 50 ms, the next one is twice as large, up to 500 operations and 1,000 rows. Slower devices keep small batches so that a local edit never waits long for the database. A push also stays below 1 MB and within the server's `maxBatch`. A server that does not report `maxBatch` gets at most 32 operations. Set `batchSize` to use a fixed number of operations instead.

Requests have no time limit of their own, because a first download on a slow connection can take a while. Browsers eventually give up on a dead connection, and the next cycle starts over. Pass `fetch` to give up sooner. Leave out the event stream, which stays open on purpose.

```ts
const sync = createSync(db, {
  ...options,
  fetch: (url, init) => {
    if (String(url).includes('action=events')) return fetch(url, init)
    const signal = AbortSignal.any([init!.signal!, AbortSignal.timeout(60_000)])
    return fetch(url, { ...init, signal })
  },
})
```

## Server options

| Option               | Default | Scope                                                                                            |
| -------------------- | ------- | ------------------------------------------------------------------------------------------------ |
| `maxRequest`         | 2 MiB   | JSON request body in bytes                                                                       |
| `maxBatch`           | 500     | Operations per push and rows per pull when the client omits `limit`                              |
| `maxPullRows`        | 1,000   | Maximum rows per pull                                                                            |
| `maxPullBytes`       | 1 MiB   | UTF-8 response bytes per pull. A larger first row travels alone                                  |
| `maxAttachment`      | 32 MiB  | Transported bytes per file                                                                       |
| `maxStorage`         | 512 MiB | Logical bytes per workspace                                                                      |
| `receiptRetentionMs` | 42 days | Receipt lifetime in milliseconds for explicit compaction                                         |
| `requestsPerMinute`  | 2,400   | Requests per user, excluding session checks                                                      |
| `cors`               | Closed  | Exact origins or a function that accepts an origin and returns a boolean or a promise of one     |
| `log`                | None    | Callback receiving `action`, `status` and `ms`. HTTP 500 events also include the private `error` |

### Storage and retries

The server keeps one current version of each row, including deletion markers, indefinitely. A receipt stores the accepted revision, time and a SHA-256 digest of the table, key and value. Run `compact` to discard receipts that have reached the retention period. This preserves the revision sequence and every pull cursor. Run `cleanup` to remove unreferenced files and unfinished uploads last modified more than 24 hours ago. Only current rows keep files in use.

`metrics.bytes` and `maxStorage` count the same logical data. The server caches usage for up to 10,000 workspaces and recounts evicted entries on demand. Each row costs its JSON value in UTF-8 bytes, the table and serialized key lengths and 32 bytes. The earlier values of the fields in its `read` rule count as well. Each receipt costs its id length plus 64 bytes. Files count once by uploaded bytes, including unfinished uploads. Budget extra disk space for SQLite pages, indexes, the WAL and legacy file copies.

Under quota pressure the server first cleans up eligible files, then removes receipts oldest first, even within the retention period. A very tight quota can leave no room for a new receipt. HTTP 507 means the live rows, deletion markers and protected file bytes would still exceed the quota. The whole request rolls back. Reduce the payload, free space or raise the quota before retrying. A workspace that is already over the quota, for example after you lowered it, still accepts deletions and edits that do not add to its size.

### Cross-origin development

For an app served from `http://localhost:5173`, start the server on its default port in a second terminal.

```sh
QUARK_CORS=http://localhost:5173 npx --no-install quarkstore-sync
```

Set the client's `endpoint` to `http://127.0.0.1:8787` and use the temporary demo token. The CLI accepts comma-separated origins. In Node, pass `cors: ['http://localhost:5173']` or `cors: origin => allowed.has(origin)`. Include the scheme and port, with no path or trailing slash. Allowed origins receive CORS headers on preflight, replies, errors and event streams. Browsers can cache a successful preflight for 600 seconds. Other origins receive no access grant. The server varies responses by `Origin`. Every sync request still needs a bearer token.

### Backup and server versions

Before upgrading a 1.1.0 server, use the 1.1.0 CLI to back up the SQLite database. In this version, the `backup` command converts a 1.1.0 database before copying it.

From the project root after building, run `docker build -f packages/sync/Dockerfile -t quark-sync .` and `docker run --rm -p 127.0.0.1:8787:8787 -v quark-data:/data -e QUARK_TOKEN quark-sync`. The CLI accepts `backup snapshot.sqlite` and `restore snapshot.sqlite`. Restore offline to a new destination. Attachments and documents share the same SQLite backup. Test the restored database before switching.

The restore command and `restoreBackup` record the restore, and devices notice it on their next synchronization. They send back the rows that the backup does not contain. A row that has also changed on the server since then becomes a conflict. Upload files again if the backup lacks them. Do not copy a database file into place instead. A copy keeps its identity, so devices only notice it while they are ahead of it and can otherwise miss changes.

Opening a 1.1.0 file converts its receipts and uploads automatically. Existing receipts start their retention period at conversion. Completed legacy files retain a copy for 1.1.0. The server stores new uploads and resumed transfers in chunks. If you switch back to 1.1.0, it can read the current rows through a snapshot and continue writing. It cannot see chunk-only files or compact receipts. A retry there goes through the usual revision check. Upgrade again to access the chunks and retained receipts. Take a backup before switching versions.

## Protocol v1

Use POST on the endpoint followed by `/v1?workspace=team&action=pull` with a Bearer authorization header and JSON body. GET /health is a liveness check.

| Action                    | Request and response                                                                                                                                                                                                                                                                                                                                      |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| session                   | `version`, which is 2 for this client. Returns authenticated id, role, last assigned revision, histories, `maxBatch`, and optionally `access` and `deleteLast`. A server with rules or connected tables answers HTTP 426 without that version                                                                                                             |
| push                      | `operations` is an array of entries with id, table, key, value and base revision. A missing or non-array value returns HTTP 400. More than `maxBatch` entries, or a key of more than 1,024 characters, returns HTTP 413. Success returns `previous`, optional `access` and ordered results with id, remote and optional `conflict`, `refused` and `again` |
| pull                      | `cursor`, optional `snapshot`, optional `only` and optional positive safe integer `limit`. Returns `changes`, `cursor`, `more` and optional `access`. Row and byte caps apply, with at least one row when any remain. Omitting `limit` requests at most `maxBatch` rows                                                                                   |
| events on open            | SSE fields `event: ready`, `id: <n>`, `data: ready`. The id is the workspace's latest revision, or zero if empty                                                                                                                                                                                                                                          |
| events on change          | `id: <n>`, `data: change` after each later committed change. The id is the workspace's latest revision after the batch. Pull authoritative rows to catch up                                                                                                                                                                                               |
| stat, upload              | Send `hash` and, for uploads, `offset`, base64 `data` and `end`. Returns `offset` and `complete`. A SHA-256 mismatch discards the upload and returns HTTP 422                                                                                                                                                                                             |
| download                  | Send `hash` and `offset` for a verified file. Returns up to 64 KiB as base64 `data` and the total `size`                                                                                                                                                                                                                                                  |
| metrics, compact, cleanup | Owner counters, expired receipt removal or orphan collection                                                                                                                                                                                                                                                                                              |

Each entry in histories has an id and a revision. The first one starts at 0. Every restore adds one with the last revision it shares with the entry before. New clients echo the latest history ID in push and pull requests. An HTTP 412 means the server changed during a cycle. Retry with a fresh session. Clients that omit the field remain supported. A custom server that omits history cannot reliably signal restores.

An edit on one side and a deletion on the other become an explicit conflict when their histories diverge. A null version in the conflict means the record was deleted. Choosing that version propagates the deletion. If a raw file copy is detected by a cursor moving backwards, the common history is unknown, so review any resulting conflicts before choosing a version.

Revisions are server-assigned. Replay an unacknowledged operation with the same workspace, user, id, table, key and value. While the receipt exists, the server reconstructs the original result from the request even if the base revision differs. The document is null if the user can no longer read it. Changing the table, key or value returns HTTP 409. After eviction or expiration, the server treats the operation as a new request. A stale base returns a conflict and a matching base can create another revision.

The sessions of both servers include their `maxBatch`. A push reply includes `previous`, the latest revision of the workspace just before that batch. A client whose cursor is at least `previous` has seen every other change, so it can move its cursor to the highest revision in the reply and skip the pull. Both fields are optional. Without them the client sends small batches and always pulls.

A server with [rules](#who-can-read-and-write) sends `access` in its session, with an `id`, the fields of each `read` rule and the values that this user may read. When it differs from the last one, the client removes the rows that it no longer covers. It then pulls from the start with `only`, the values that are new, and gets just the rows that match them. New rules cause a complete snapshot instead. Rows that leave the reach of a user arrive as deletions. Someone who never could read a row receives nothing about it. A person who joins a project later can get the key of a row that had already left it, without its document.

Replies to a push and a pull carry the `id` of the access that decided them. If it is not the one from the session, the access changed in between. The client leaves that reply aside and starts again with a new session.

`refused` in a push result says that the server will not accept this version. With `again`, the client sends the edit once more after the rest of its queue, because another edit can still make it possible. A server whose tables refer to each other sets `deleteLast` in the session. A client that needs more than one batch then sends its deletions after everything else. A result can contain a document that differs from the one in the request, for example after the database filled a default. The client stores it. An error reply can have a `message` for the logs of the application.

Return HTTP 507 only when the workspace as a whole lacks space, because the client then skips similar edits until its next cycle. For a limit on a single document return HTTP 413.

Both servers set `compactReceipts: true` on session and push responses to indicate that it uses the compact receipt store. A 1.1.0 server omits this flag and retains its own receipts. If a retry goes back to 1.1.0 after an attempt on a server with compact receipts, the client accounts for the missing store.

Only a push conflict without a receipt can include `discardedThrough`. At the time of the lookup, it is the highest revision of any receipt discarded in this workspace by compaction or quota eviction. The server saves this maximum in the same transaction as the deletion and omits it until the first discard. Receipts below the maximum may still exist.

The client records the session revision, falling back to the pull cursor if the server omits it. A discard mark at or below that revision rules out eviction of the first attempt's receipt. Even with a higher mark, a different document at the very next revision rules out acceptance. The original push and a subsequent change would each need a revision.

Pull returns the latest version of each row changed after the cursor, in revision order. A snapshot already in progress can continue at its cursor. Older servers may answer `expired`. In that case read a snapshot from cursor zero and preserve local intents. On every event stream connection, compare the ready id with the local cursor and catch up if behind.
