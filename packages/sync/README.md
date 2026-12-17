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
  authorize: async (token, workspace) => lookupMembership(token, workspace)
})
await server.listen(8787)
```

Return an id and a role of owner, editor or reader, or undefined to deny access. Readers fetch records and files. Editors can push and upload. Owners also manage compaction, cleanup and metrics. Only expose the reference service to trusted clients. Configure maxRequest, maxBatch, maxStorage, maxAttachment and requestsPerMinute. Storage accounting covers logical payloads. SQLite page, index and WAL overhead require additional space.

From the project root after building, run `docker build -f packages/sync/Dockerfile -t quark-sync .` and `docker run --rm -p 127.0.0.1:8787:8787 -v quark-data:/data -e QUARK_TOKEN quark-sync`. The CLI accepts `backup snapshot.sqlite` and `restore snapshot.sqlite`. Restore offline to a new destination. Attachments and documents share the same SQLite backup. Test the restored database before switching.

The restore command and `restoreBackup` record the restore, and devices notice it on their next synchronization. They send back the rows that the backup does not contain. A row that has also changed on the server since then becomes a conflict. Upload files again if the backup lacks them. Do not copy a database file into place instead. A copy keeps its identity, so devices only notice it while they are ahead of it and can otherwise miss changes.

## Protocol v1

Use POST on the endpoint followed by `/v1?workspace=team&action=pull` with a Bearer authorization header and JSON body. GET /health is a liveness check.

| Action | Request and response |
| --- | --- |
| session | Returns authenticated id, role, last assigned revision and histories |
| push | operations with id, table, key, value and base revision. Returns ordered results with id, remote and optional conflict |
| pull | cursor and optional snapshot. Returns changes, cursor, more or expired |
| events | SSE stream with change hints. Pull authoritative rows after each hint |
| stat, upload | hash plus offset, base64 data and end on upload. Returns offset and complete |
| download | hash and offset. Returns base64 data and total size |
| metrics, compact, cleanup | Owner counters, history compaction or orphan collection |

Each entry in histories has an id and a revision. The first one starts at 0. Every restore adds one with the last revision it shares with the entry before. New clients echo the latest history ID in push and pull requests. An HTTP 412 means the server changed during a cycle. Retry with a fresh session. Clients that omit the field remain supported. A custom server that omits history cannot reliably signal restores.

An edit on one side and a deletion on the other become an explicit conflict when their histories diverge. A null version in the conflict means the record was deleted. Choosing that version propagates the deletion. If a raw file copy is detected by a cursor moving backwards, the common history is unknown, so review any resulting conflicts before choosing a version.

Revisions are server-assigned. Replay an unacknowledged operation with the same id. On expiration, read the snapshot from cursor zero and preserve local intents. Tombstones remain in the latest document set. Cleanup retains files referenced in current documents and retained history. This server targets one server instance. Keep uploads below the configured file limit and batch bodies below the request limit.
