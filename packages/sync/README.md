# QuarkStore Sync

[Documentation](https://jeanribeiro.dev/quarkstore/platform/sync) · [Source](https://github.com/jeeanribeiro/quarkstore/tree/main/packages/sync) · MIT

```sh
npm install @quarkstore/sync @quarkstore/db
```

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

## Adding sync and changing configuration

On startup, a writer compares local keys with saved bases, pending edits and conflicts in a read-only transaction per table. It queues untracked rows in small batches. Each write transaction reads the batch's key range again to check that the rows still exist and are still untracked. This picks up rows created before sync was installed or through a handle without a hook. A reader skips this step. An equal server document settles silently. Other versions merge or become conflicts.

An invalid existing row stays local. The client sends the valid rows and pulls other changes before `start()` rejects with the table, key and field path. Later cycles continue syncing the other rows. Fix the row through a synchronized handle to queue it immediately. The next `start()` checks untracked rows again.

This check also runs on the first manual flush. It does not run on every poll. Direct IndexedDB writes and handles without the hook cannot record changes to previously synchronized rows or deletions. Make those edits through a synchronized handle.

The local binding protects the workspace and account. The authenticated user must match the saved principal and any supplied `userId`. You can start supplying a matching `userId`, move the endpoint or change `tables`. Dispose the old client before creating another on the same handle. Tabs with different table lists can overlap during an update. Adding a table rewinds the pull cursor to include earlier changes. Saved revisions prevent rewriting current rows. Removing a table pauses its queued edits until it returns. The pending count includes paused edits. Browser storage remains accessible to scripts on the same origin.

## Offline operations

Updates and their pending intents share one transaction. Unsent edits to a key coalesce. Before sending a request the client records the exact operation and the latest server revision it knows. If the request or reply is lost, the client replays the same ID, value and base revision before sending a later edit or merging a pull for that row. A matching document confirms the write. Fields that still match the sent value keep any newer local edit. When the server can rule out having accepted the first attempt, disjoint changes merge as usual.

Compaction can expire receipts after the retention period. Quota pressure can evict them immediately. A server rolled back to 1.1.0 also cannot see receipts stored by this version. If a retry then conflicts and the original outcome is uncertain, the client tries the merge twice, once from the original base and once from the sent value. It applies the result only if both merges succeed and agree. Otherwise it keeps the local and remote versions for review. This protects edits that reverted a field, deletions and re-created rows. The conflict lists the disputed field paths or `$` for a whole-document conflict.

Each cycle takes the pending keys once, sends each row at most once and then pulls. The reference server reports whether anyone else wrote before a push. If nobody did, the cycle ends there without downloading its own rows again. Each pull page commits together and produces at most one local notification. Empty pages with an unchanged cursor cause no write. Snapshot pulls advance the cursor only on the final page.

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

A remote row can repeat a value that a unique index already holds for another row on this device. Both stay as they are, and the remote row becomes a conflict whose `fields` name the unique index. Its `local` version is null if the device does not have that row, so choosing `'local'` deletes it everywhere. Resolve it with a document that has another value, or change the other row first and choose `'remote'`.

A remote document can also name a primary key other than the key of its row. The reference server stores documents as received, so a writer that bypasses this client can create one. The device keeps what it has under that key and records a conflict whose `fields` include the primary key. Every other row keeps syncing. `resolve` refuses `'remote'` for such a conflict. Choose `'local'`, which deletes the row everywhere when `local` is null, or pass a document that carries the key of its row.

If the server rejects a batch because of a missing attachment (409), a size limit (413) or a storage quota (507), the client retries smaller batches. An edit refused on its own stays in the queue. Other edits and deletions that fit can still go through, and the client pulls remote changes before `flush()` rejects with the server status. After an edit is refused for lack of storage, the rest of that cycle skips edits that cannot need less. Those documents are at least as large, grow at least as much and also create a row if the refused edit did. A long queue on a full workspace then costs a few refused requests, not one per row.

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

`server.listen()` and `server.listen(0)` pick a free port and skip ports that browsers and `fetch` refuse, while the server uses an explicit nonzero port as given.

Return an id and a role of owner, editor or reader, or undefined to deny access. Readers fetch records and files. Editors can push and upload. Owners also manage compaction, cleanup and metrics. Run one server instance per SQLite file and only expose it to trusted clients.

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

`metrics.bytes` and `maxStorage` count the same logical data. The server caches usage for up to 10,000 workspaces and recounts evicted entries on demand. Each row costs its JSON value in UTF-8 bytes, the table and serialized key lengths and 32 bytes. Each receipt costs its id length plus 64 bytes. Files count once by uploaded bytes, including unfinished uploads. Budget extra disk space for SQLite pages, indexes, the WAL and legacy file copies.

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

| Action                    | Request and response                                                                                                                                                                                                                                                 |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| session                   | Returns authenticated id, role, last assigned revision, histories and `maxBatch`                                                                                                                                                                                     |
| push                      | `operations` is an array of entries with id, table, key, value and base revision. A missing or non-array value returns HTTP 400. More than `maxBatch` entries returns HTTP 413. Success returns `previous` and ordered results with id, remote and optional conflict |
| pull                      | `cursor`, optional `snapshot` and optional positive safe integer `limit`. Returns `changes`, `cursor` and `more`. Row and byte caps apply, with at least one row when any remain. Omitting `limit` requests at most `maxBatch` rows                                  |
| events on open            | SSE fields `event: ready`, `id: <n>`, `data: ready`. The id is the workspace's latest revision, or zero if empty                                                                                                                                                     |
| events on change          | `id: <n>`, `data: change` after each later committed change. The id is the workspace's latest revision after the batch. Pull authoritative rows to catch up                                                                                                          |
| stat, upload              | Send `hash` and, for uploads, `offset`, base64 `data` and `end`. Returns `offset` and `complete`. A SHA-256 mismatch discards the upload and returns HTTP 422                                                                                                        |
| download                  | Send `hash` and `offset` for a verified file. Returns up to 64 KiB as base64 `data` and the total `size`                                                                                                                                                             |
| metrics, compact, cleanup | Owner counters, expired receipt removal or orphan collection                                                                                                                                                                                                         |

Each entry in histories has an id and a revision. The first one starts at 0. Every restore adds one with the last revision it shares with the entry before. New clients echo the latest history ID in push and pull requests. An HTTP 412 means the server changed during a cycle. Retry with a fresh session. Clients that omit the field remain supported. A custom server that omits history cannot reliably signal restores.

An edit on one side and a deletion on the other become an explicit conflict when their histories diverge. A null version in the conflict means the record was deleted. Choosing that version propagates the deletion. If a raw file copy is detected by a cursor moving backwards, the common history is unknown, so review any resulting conflicts before choosing a version.

Revisions are server-assigned. Replay an unacknowledged operation with the same workspace, user, id, table, key and value. While the receipt exists, the server reconstructs the original result from the request even if the base revision differs. Changing the table, key or value returns HTTP 409. After eviction or expiration, the server treats the operation as a new request. A stale base returns a conflict and a matching base can create another revision.

The session of the reference server includes its `maxBatch`. A push reply includes `previous`, the latest revision of the workspace just before that batch. A client whose cursor is at least `previous` has seen every other change, so it can move its cursor to the highest revision in the reply and skip the pull. Both fields are optional. Without them the client sends small batches and always pulls.

Return HTTP 507 only when the workspace as a whole lacks space, because the client then skips similar edits until its next cycle. For a limit on a single document return HTTP 413.

The reference server sets `compactReceipts: true` on session and push responses to indicate that it uses the compact receipt store. A 1.1.0 server omits this flag and retains its own receipts. If a retry goes back to 1.1.0 after an attempt on a server with compact receipts, the client accounts for the missing store.

Only a push conflict without a receipt can include `discardedThrough`. At the time of the lookup, it is the highest revision of any receipt discarded in this workspace by compaction or quota eviction. The server saves this maximum in the same transaction as the deletion and omits it until the first discard. Receipts below the maximum may still exist.

The client records the session revision, falling back to the pull cursor if the server omits it. A discard mark at or below that revision rules out eviction of the first attempt's receipt. Even with a higher mark, a different document at the very next revision rules out acceptance. The original push and a subsequent change would each need a revision.

Pull returns the latest version of each row changed after the cursor, in revision order. A snapshot already in progress can continue at its cursor. Older servers may answer `expired`. In that case read a snapshot from cursor zero and preserve local intents. On every event stream connection, compare the ready id with the local cursor and catch up if behind.
