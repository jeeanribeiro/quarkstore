# QuarkStore Sync

[Documentation](https://jeanribeiro.dev/quarkstore/platform/sync) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/sync) · MIT

```sh
npm install @quarkstore/sync @quarkstore/db
```

Install replication before the first local write. Each device needs its own IndexedDB database, with a distinct name for each account and workspace. Register the same configuration in every writing tab or worker. Direct IndexedDB writes bypass the queue. Existing rows need to be explicitly submitted with put or bulkPut. Use immutable JSON documents with string or finite numeric primary keys. Write timestamps as numbers. Use attachment references for files.

```ts
import { createSync } from '@quarkstore/sync'

const sync = createSync(db, {
  endpoint: '/api/sync', workspace: 'team', userId: 'alice',
  token: async () => getAccessToken(), tables: ['tasks']
})
const unsubscribe = sync.subscribe(status => console.log(status.state))
await sync.start()
```

The authenticated user must match userId when supplied. The server checks workspace membership for each request. A persisted local binding rejects account or workspace switches. This is a guard against accidental reuse. Browser storage remains accessible to scripts on the same origin.

## Offline operations

Updates and their latest pending intent share one transaction. Pending changes to the same key coalesce. Use bulkDelete instead of clear on replicated tables. Use `automatic: false` for manual replication. Invoke `flush()` to retry. The automatic client uses fetch-based server-sent events, polling and delayed retries. Web Locks serialize flushes when available. `stop()` pauses scheduled work. `dispose()` also removes the write hook. Keep the hook installed while editing offline.

Read `getStatus()` or await `stats()` for pending and conflict counts, retries, errors and transfer counters. Resolve a record returned by `await sync.conflicts()` with `await sync.resolve(conflict, 'local')`, `'remote'`, or a complete merged document. A null document represents deletion. Disjoint field edits merge recursively. Arrays and attachments are atomic.

Later edits to a conflicted row update its local version and wait for resolution. Keep the complete conflict object, including its optional `history` field. `resolve` rejects an outdated choice when the history or either version has changed since you read it. Read `conflicts()` again and ask the user to review the latest values.

A remote row can repeat a value that a unique index already holds for another row on this device. Both stay as they are, and the remote row becomes a conflict whose `fields` name the unique index. Its `local` version is null if the device does not have that row, so choosing `'local'` deletes it everywhere. Resolve it with a document that has another value, or change the other row first and choose `'remote'`.

Pushes are split to stay below 1 MB, and further when the server answers 413. A document that is too large by itself or refers to a missing attachment stays in the queue. All other changes go through, and `flush()` rejects with an error whose `status` is 413 or 409.

```ts
const attachment = await sync.upload(new Uint8Array(await file.arrayBuffer()))
await db.tasks.put({ ...task, attachment })
const bytes = await sync.download(attachment)
```

Uploads resume by digest and offset. SHA-256 covers the transported bytes. Pass a shared codec as the second argument of upload and download for compressed files. Pass an AbortSignal as the third argument. The application must keep the original bytes for retries and complete the upload before submitting a reference.

## Reference server

Node 22.15 or newer with node:sqlite is recommended. From an installed archive, run `npx --no-install quarkstore-sync` on loopback. The default workspace is demo. The CLI prints a temporary one-hour token only for the loopback demonstration. Set QUARK_TOKEN for a fixed owner, QUARK_WORKSPACE for a different workspace and QUARK_DB for a persistent path. HOST and PORT default to 127.0.0.1 and 8787. Use an authenticated TLS reverse proxy for network access.

```ts
import { createSyncServer } from '@quarkstore/sync/server'

const server = createSyncServer({
  file: 'team.sqlite',
  authorize: async (token, workspace) => lookupMembership(token, workspace),
})
await server.listen(8787)
```

Return an id and a role of owner, editor or reader, or undefined to deny access. Readers fetch records and files. Editors can push and upload. Owners also manage compaction, cleanup and metrics. Run one server instance per SQLite file and only expose it to trusted clients.

| Option               | Default | Scope                                                                                            |
| -------------------- | ------- | ------------------------------------------------------------------------------------------------ |
| `maxRequest`         | 2 MiB   | JSON request body in bytes                                                                       |
| `maxBatch`           | 64      | Operations per push and rows per pull when the client omits `limit`                              |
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

`metrics.bytes` and `maxStorage` count the same logical data. The server caches usage for up to 10,000 workspaces and recounts evicted entries on demand. Each row costs its JSON value in UTF-8 bytes, the table and serialized key lengths and 32 bytes. Each receipt costs its id length plus 64 bytes. Files count once by uploaded bytes, including unfinished uploads. Budget extra disk space for SQLite pages, indexes, the WAL and legacy file copies.

Under quota pressure the server first cleans up eligible files, then removes receipts oldest first, even within the retention period. A very tight quota can leave no room for a new receipt. HTTP 507 means the live rows, deletion markers and protected file bytes would still exceed the quota. The whole request rolls back. Reduce the payload, free space or raise the quota before retrying.

### Cross-origin development

For an app served from `http://localhost:5173`, start the server on its default port in a second terminal.

```sh
QUARK_CORS=http://localhost:5173 npx --no-install quarkstore-sync
```

Set the client's `endpoint` to `http://127.0.0.1:8787` and use the temporary demo token. The CLI accepts comma-separated origins. In Node, pass `cors: ['http://localhost:5173']` or `cors: origin => allowed.has(origin)`. Include the scheme and port, with no path or trailing slash. Allowed origins receive CORS headers on preflight, replies, errors and event streams. Browsers can cache a successful preflight for 600 seconds. Other origins receive no access grant. The server varies responses by `Origin`. Every sync request still needs a bearer token.

### Backup and server versions

From the project root after building, run `docker build -f packages/sync/Dockerfile -t quark-sync .` and `docker run --rm -p 127.0.0.1:8787:8787 -v quark-data:/data -e QUARK_TOKEN quark-sync`. The CLI accepts `backup snapshot.sqlite` and `restore snapshot.sqlite`. Restore offline to a new destination. Attachments and documents share the same SQLite backup. Test the restored database before switching.

The restore command and `restoreBackup` record the restore, and devices notice it on their next synchronization. They send back the rows that the backup does not contain. A row that has also changed on the server since then becomes a conflict. Upload files again if the backup lacks them. Do not copy a database file into place instead. A copy keeps its identity, so devices only notice it while they are ahead of it and can otherwise miss changes.

Opening a 1.1.0 file converts its receipts and uploads automatically. Existing receipts start their retention period at conversion. Completed legacy files retain a copy for 1.1.0. The server stores new uploads and resumed transfers in chunks. If you switch back to 1.1.0, it can read the current rows through a snapshot and continue writing. It cannot see chunk-only files or compact receipts. A retry there goes through the usual revision check. Upgrade again to access the chunks and retained receipts. Take a backup before switching versions.

## Protocol v1

Use POST on the endpoint followed by `/v1?workspace=team&action=pull` with a Bearer authorization header and JSON body. GET /health is a liveness check.

| Action                    | Request and response                                                                                                                                                                                                                                  |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| session                   | Returns authenticated id, role, last assigned revision and histories                                                                                                                                                                                  |
| push                      | `operations` is an array of entries with id, table, key, value and base revision. A missing or non-array value returns HTTP 400. More than `maxBatch` entries returns HTTP 413. Success returns ordered results with id, remote and optional conflict |
| pull                      | `cursor`, optional `snapshot` and optional positive safe integer `limit`. Returns `changes`, `cursor` and `more`. Row and byte caps apply, with at least one row when any remain. Omitting `limit` requests at most `maxBatch` rows                   |
| events on open            | SSE fields `event: ready`, `id: <n>`, `data: ready`. The id is the workspace's latest revision, or zero if empty                                                                                                                                      |
| events on change          | `id: <n>`, `data: change` after each later committed change. The id is the workspace's latest revision after the batch. Pull authoritative rows to catch up                                                                                           |
| stat, upload              | Send `hash` and, for uploads, `offset`, base64 `data` and `end`. Returns `offset` and `complete`. A SHA-256 mismatch discards the upload and returns HTTP 422                                                                                         |
| download                  | Send `hash` and `offset` for a verified file. Returns up to 64 KiB as base64 `data` and the total `size`                                                                                                                                              |
| metrics, compact, cleanup | Owner counters, expired receipt removal or orphan collection                                                                                                                                                                                          |

Each entry in histories has an id and a revision. The first one starts at 0. Every restore adds one with the last revision it shares with the entry before. New clients echo the latest history ID in push and pull requests. An HTTP 412 means the server changed during a cycle. Retry with a fresh session. Clients that omit the field remain supported. A custom server that omits history cannot reliably signal restores.

An edit on one side and a deletion on the other become an explicit conflict when their histories diverge. A null version in the conflict means the record was deleted. Choosing that version propagates the deletion. If a raw file copy is detected by a cursor moving backwards, the common history is unknown, so review any resulting conflicts before choosing a version.

Revisions are server-assigned. Replay an unacknowledged operation with the same workspace, user, id, table, key and value. While the receipt exists, the server reconstructs the original result from the request even if the base revision differs. Changing the table, key or value returns HTTP 409. After eviction or expiration, the server treats the operation as a new request. A stale base returns a conflict and a matching base can create another revision.

Pull returns the latest version of each row changed after the cursor, in revision order. A snapshot already in progress can continue at its cursor. Older servers may answer `expired`. In that case read a snapshot from cursor zero and preserve local intents. On every event stream connection, compare the ready id with the local cursor and catch up if behind.
