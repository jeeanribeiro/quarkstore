# Changelog

## 2.0.1 · 2026-12-28

DB, Reactive, React, Vue, Svelte, Sync and DevTools move to 2.0.1 together. DB and Reactive have new code. The other five depend on exact versions of them. `@quarkstore/core`, `@quarkstore/localforage`, `@quarkstore/idb-keyval` and `quarkstore-idb` have fixes of their own in [1.0.1](#101--2026-12-28). Wasm stays at 1.1.0 and the idb and Dexie adapters at 1.0.0. The public APIs and the formats on disk stay the same. See the [upgrade guide](site/release-2-0.md) for installation.

- **A database that stopped answering.** WebKit does not store a `Blob` or a `File` in a private window. A DB write with a file could stay without an answer there and block its table until the page was loaded again. It now rejects with the error of the browser, and the database keeps working. This covers `put`, `add`, `bulkPut`, `update`, `updateAll`, transactions, imports and restores. ([#3](https://github.com/jeeanribeiro/quarkstore/issues/3))
- **Live results that stayed behind.** After a slow read, a live query waited for as long again before it read the next change, such as an edit in another tab. If the browser suspended the page during that read, for example because someone switched to another app, it waited for as long as the page had been away. Edits on the page itself did not show during the wait either. It now waits for one second at most. On an iPhone that spent 30 seconds in another app, the next edit [showed after 1.0 s instead of 29.1 s](bench/evidence/2026-12-28/README.md).
- **Fewer requests in transactions.** A transaction with a callback no longer sends requests of its own to check that the callback is still inside the transaction, unless the callback keeps it waiting. In WebKit windows it also reads the revision later. In the WebKit build for Windows, the first save of a search index with two rows takes 82 ms instead of 125 ms. Dexie takes 79 ms there. A first `put` outside a transaction still takes about 51 ms there, against 20 ms with Dexie. In Chromium, Firefox, Chrome and Edge, 2.0.1 [takes as long as 2.0.0](bench/evidence/2026-12-27/README.md#db-201-compared-with-200). ([#5](https://github.com/jeeanribeiro/quarkstore/issues/5))
- **Size.** With gzip, DB grows from 11,296 to 11,789 bytes and the migration entry from 2,491 to 2,787.

## 2.0.0 · 2026-12-26

DB, Reactive, React, Vue, Svelte, Sync and DevTools move to 2.0.0 together. Wasm moves to 1.1.0. The two key-value packages and four compatibility adapters stay at 1.0.0. The code is the same as in 2.0.0-rc.1 and Wasm 1.1.0-rc.1. See the [upgrade guide from 1.1.0](site/release-2-0.md) for installation, checks and rollback.

[Release files](https://github.com/jeeanribeiro/quarkstore/releases/tag/v2.0.0) · [Verification](VERIFICATION.md#platform-200)

### Highlights

- **Related rows.** `include` adds the user of a task, its labels or its latest comments to each result, in one transaction.
- **Sums and groups.** `summarize` returns counts, exact sums, averages and extremes, for all rows or in groups.
- **Live, without reading again.** Lists with related rows and totals follow a small local edit by its difference.
- **Sync with Postgres.** A new server connects tables that other programs already use. Both servers have rules for who reads and writes each row.

### Before upgrading

- **Audit `update()` callbacks.** Returning `undefined` used to delete the row. It now keeps the stored row without a write, revision or notification. Return `null` to delete.
- **Check range filters and optional sort fields.** Queries and live results apply every `between()` condition. Even an interval with no bounds requires a valid key. In-memory sorts put missing or invalid keys last in both directions. An index on the sort field omits those rows. Check the plan, diagnostics and DevTools for omissions.
- **Check transaction error handling.** A failed write aborts the transaction even when caught. Once the native transaction starts, an idle callback or one that resumes from a timer or another task aborts it. Catch failures outside and await only scoped operations inside.
- **Check schema names.** TypeScript rejects reserved public names. Rename conflicting declarations and plan a migration for any stored data.
- **Review the Sync table list before startup.** Writers now queue existing unsynchronized rows for upload. Use explicit JSON values for properties that other devices need. Undefined object properties stay local and are omitted from replication.
- **Check conflicts after `start()` and `flush()`.** Both wait for edits committed to active tables before the call, including newer edits queued behind a failed push. Success can still leave conflicts. Review both versions if receipt eviction or server rollback makes a retry uncertain and the two possible histories disagree.
- **Back up the Sync server before switching versions.** Use the current server’s CLI before installing 2.0 on the server. The `backup` command of 2.0 converts a 1.1.0 database before copying it. Existing files and partial uploads convert automatically. On downgrade, 1.1.0 can read rows and continue writing. Upload chunk-only files again or upgrade again to read them. Only the newer server can see compact receipts.
- **Check custom Sync requests.** Malformed requests, including a missing or non-array `operations` field, return HTTP 400. Lists larger than `maxBatch` still return 413. Its default is now 500, so set `maxBatch: 64` to keep the previous limit. Reusing a retained operation ID with different content returns 409. Use a fresh ID for each new edit.

### DB

- `include(query, relations)` adds related rows with `one`, `list` and `many`. `many` accepts an order and a limit for each row, or a summary. Without an index, `scan()` reads the related table once for all rows. Relations can be nested, and results have pages and a query plan.
- `summarize(query, measures, { by })` computes `'count'`, `sum`, `average`, `min` and `max` while it goes through the rows, without keeping them in memory. Sums do not depend on the order of the rows.
- `query.filter(test, ...values)` applies any condition in JavaScript before the limit, also in pages, counts, `updateAll` and live queries. `query.each(visit)` goes through a large result in batches.
- After `scan()`, TypeScript accepts every comparable field in `where`, `between` and `orderBy`. Conditions without an index and filters read rows in batches instead of one at a time.
- `observe(listener, { old: true })` adds the replaced version of each row for writes of up to 64 rows. `applyChanges` brings the rows of a query up to date from those changes.
- Schema errors say what to change. A table that was added without a new version used to fail with `Missing table`. The message now names the version to set, or the entry for `drop`. The same goes for changed indexes, changed primary keys, booleans in an index and a database that other code created.
- A `put` without a key names the table and the field, and an `update` callback that returns only the changed fields is told to return the whole row. Both used to reject with a bare browser error or `Cannot change primary key`.
- Transaction callbacks can await scoped reads and generated keys and return a result after commit. Use `mode: 'readonly'` for a multi-table snapshot.
- Query several values with `anyOf`, match string prefixes with `startsWith` and index array elements with `multi: true`. Invalid filters and prefixes identify their table, field and value kind. Invalid primary keys in reads, updates and deletes identify their table and value kind.
- Merge a patch with `update` or edit a selection atomically with `updateAll` and `deleteAll`. A patch that repeats the stored values writes nothing and notifies nobody.
- Empty intervals return no rows and a count of zero once index and pagination requirements are met. `scan()` still allows indexed ordering and pagination.
- Descending reads of a single index key now return the correct first row and pages in Firefox, including on compound indexes.
- When equality fixes every field of a single or compound index, reads can use primary key order and skip directly to the requested primary key range. Cursor read diagnostics show how many rows were examined and returned.
- Batch scheduling no longer chains requests for the rest of a page’s life after two slow gaps. It checks the suspicion with requests that carry no value, after the callback of a transaction that has one, confirms chaining every ten seconds and returns to queued requests when the page allows it. Large values, hooks and busy pages keep queued requests. Set `serial` to choose a mode yourself. The `schedule` diagnostic reports each change.
- An operation that finds its connection closed opens the database again and continues. This happens after someone clears the site data or the browser loses its storage process. It used to reject with an `InvalidStateError`.
- A value that the browser cannot store, such as a function or a proxy from Vue or Svelte state, rejects with a `DataCloneError` that names the table, the row in a batch and the field.
- An observer or diagnostics listener that throws no longer stops the others or the notification of other tabs. Its error is reported like any uncaught error.
- Descending reads without a limit need a single request in browsers without `getAllRecords`.
- Backups keep negative zero, invalid dates, regular expressions, sparse arrays and `Float16Array`. An export used to turn array holes into `null` and to write `Float16Array` values that no restore could read. It now stops at a row that it cannot represent and names the table and key.
- Internal connection and notification names are available as tables.
- On Node 22.12 or newer, `require()` loads the same modules as `import` for DB, migrations, Reactive, React, Vue, Svelte, Sync, the Sync server, DevTools and the Wasm JavaScript APIs. DB migrations, Wasm frames and the Sync server include Node10 type mappings.

### Live queries and bindings

- `live` accepts the results of `include` and `summarize`. After a local commit of up to 64 rows, related rows and totals change in memory. Only rows that are new to a list read their relations.
- React, Vue and Svelte accept both. `useLive(summarize(…))` needs no dependency list in React.
- Reactive’s `live(db, tables, read)` watches a computed value from one snapshot and suppresses repeated values by identity.
- In React, Vue and Svelte, `useQuery` accepts disabled inputs. Both `useQuery` and `useLive` support `keepPrevious`.
- React’s `useLive` tracks a computation with a dependency list. Vue’s tracks a getter returning a computation. Svelte’s accepts a computation or a readable store of computations. Svelte also exports `createQuery` as `useQuery`.
- A subscriber that throws no longer stops the others or passes for a failed read or mutation. An error reaches the console when a subscriber has no `error` handler.
- A live query whose read failed tries again when the page returns to view or comes back online. It used to wait for the next commit.
- In browsers without `BroadcastChannel`, frequent commits from another tab no longer restart a running read. The query shows that result and then reads again.

### Sync client

- An edit that the server does not accept becomes a conflict with a `refused` reason. The rest of the queue goes through, and changing the row again sends the new version.
- When the access of a person changes, their devices remove the rows that went out of reach and download only the ones that are new to them. Edits that were waiting stay as conflicts.
- What the server adds to a row, such as a default of its database, arrives with the reply to the push.
- An error of a request includes the message of the server, for example that an attachment is missing.
- An up-to-date device no longer downloads the rows that it has just sent. The push reply tells the client whether anyone else wrote in the meantime.
- Large queues and first downloads need fewer round trips. While the device stores them quickly, pushes grow from 32 to 500 operations and pulls from 128 to 1,000 rows. `batchSize` sets a fixed number of operations.
- Local writes look for open conflicts once per transaction, not once per row.
- A long queue on a full workspace costs a few refused requests per cycle. It used to send one request for every row, which could exhaust the rate limit before the pull. Edits that fit still go through.
- Sync replays an unconfirmed push before sending a newer edit to the same row, including after reload. Disjoint edits still merge after a lost request. When the first outcome is uncertain, a conflict can include the sent value as `alternative`. You can omit it when calling `resolve()`.
- Startup checks for unsynchronized rows in read-only transactions and rechecks them by key range while queuing small batches. Invalid existing rows stay local while valid changes flow both ways. Startup reports the error after the cycle and checks those rows again on the next start. Invalid values identify the table, key and field.
- Continuous edits no longer delay scheduled syncs or keep a cycle from pulling. Each cycle sends a row at most once before pulling. Visible tabs with Web Locks share the 250 ms interval between automatic cycles per database. Explicit calls bypass that interval.
- Background timers no longer stall visible tabs. Edits still sync with every tab hidden. Other tabs refresh their pending counts when a push is acknowledged.
- Retries use randomized exponential delays. Edits and server hints respect the delay. Explicit sync requests, coming online and returning to a visible page bypass it.
- Sync commits a pull page and its cursor together. Live queries receive at most one notification per page. Empty pages with an unchanged cursor skip the write.
- Sync reads metadata for a batch with bounded IndexedDB range requests when the keys share a table and type. Sparse ranges containing unrelated records fall back to individual reads.
- A storage quota error (507) now isolates the refused edit. Smaller edits, deletions and pulls can proceed while that edit stays queued for retry.
- A remote document that names another primary key becomes a conflict whose `fields` include the primary key. It used to fail every pull with `Remote primary key mismatch`. Other rows keep syncing. Resolve it with `'local'` or a document that carries the key of its row.
- Visible tabs share an event stream with Web Locks and catch up on reconnect and resume. The client backs off after connection failures and when a stream lasts less than five seconds.
- Clients can change endpoints, add a matching user ID or adjust the table list while keeping queued edits and account isolation.
- Sync isolates status listener errors, returns to idle on cancellation and identifies configuration mistakes individually.

### Sync server

- New: `@quarkstore/sync/postgres`. It takes a pool of `pg`, the `sql` of `postgres` or PGlite, on Postgres 14 or newer. It connects existing tables through triggers, so devices see what other programs commit and those programs see the edits of devices. Defaults, constraints and triggers of the database apply. Tables without `from` are stored as JSON. Several servers can share one database.
- New: `tables` lists what clients can use, with a `read` rule by field and a `write` function that runs inside the transaction. Without it, everyone in a workspace still reads and writes every table.
- New: `fetch` answers the requests of frameworks and runtimes with the web `Request` and `Response`.
- A server with rules or connected tables answers clients from 1.1.0 with HTTP 426. They would keep rows that a person may no longer read.
- Errors can include a `message`, and the log includes the error behind HTTP 409 and 507.
- `maxBatch` now defaults to 500 operations. The session includes the limit, and push replies include the previous revision of the workspace. Clients from 1.1.0 ignore both fields.
- A workspace that is over its quota accepts deletions and edits that do not add to its size. After you lowered a quota, it used to refuse those too.
- Pulls return the latest change per row across compaction. Clients can request larger pages with `limit`. Event streams report the workspace revision on connection and after each committed batch.
- The server updates usage incrementally and caches counts for up to 10,000 workspaces. Receipts store a digest and expire on compaction after 42 days by default. Quota pressure reclaims eligible files and the oldest receipts before refusing a write.
- Uploads and downloads use indexed chunks.
- Enable cross-origin browser clients with `cors` or `QUARK_CORS`. Browsers can cache successful preflights for ten minutes. Idle rate limits expire and logs identify sessions and include the error behind HTTP 500.
- Calling `listen()` without a port picks a free port and skips ports that browsers and `fetch` refuse.

## 1.1.0 · 2026-12-17

[Release files](https://github.com/jeeanribeiro/quarkstore/releases/tag/v1.1.0) · [Upgrade guide](https://jeanribeiro.dev/quarkstore/release-1-1) · [Verification](VERIFICATION.md#platform-110)

This release updates DB, Reactive, Sync, React, Vue, Svelte and DevTools together. The key-value packages, compatibility adapters and Wasm stay at 1.0.0.

- Sync confirms successful writes in one transaction per batch. A newer edit made while the request is in flight stays in the offline queue.
- Sync server: answer a malformed request target with 400 instead of ending the process. Read an oversized request to its end, so that its connection can be used again.
- Sync: keep a conflict open when its row is edited, until `resolve` is called. `resolve` now also rejects a conflict whose local version has changed since it was read.
- Sync: report a remote row that repeats a unique value as a conflict. Split large pushes, and set aside a document that the server refuses. Neither stops the other changes any more.
- Sync: detect a server restored with the CLI or `restoreBackup` and recover missing changes. Conflicts carry a history ID so a reused revision cannot validate an outdated choice. Concurrent deletions and edits require a decision. The server rejects requests pinned to a different history with HTTP 412. Existing databases gain a `histories` table.
- DB: run pending migrations in order and defer destructive drops when possible so devices can skip releases. Fresh stores keep running seed migrations by default. Set `migrateOnCreate: false` for migrations that only make sense on an existing database.
- DB: prefer the index that matches a query exactly over a longer one. This finds rows that lack the other fields. Without `orderBy`, such a query can return its rows in a different order than before. `explain()` adds `requires`, the fields that a row needs to be found.
- Live queries: publish a running read before starting another. Frequent commits from another tab no longer hold back updates, and the query pauses between reads so that the other tab can write.

## 1.0.1 · 2026-12-28

Fixes for `@quarkstore/core`, `@quarkstore/localforage`, `@quarkstore/idb-keyval` and `quarkstore-idb`. The public APIs and the formats on disk stay the same.

### Data that could get lost

- **Many new stores at once.** With `@quarkstore/localforage`, an app that opened ten or more new stores of one database at the same time could get some of them in localStorage. On the next visit those values were missing. An iPhone lost 8 of 20 values this way. The stores are now created together in one upgrade and always stay in IndexedDB. An upgrade by another tab no longer ends in `Concurrent schema changes`, also in `quarkstore-idb`. See [how to copy back the values](https://github.com/jeeanribeiro/quarkstore/blob/main/packages/localforage/README.md#values-that-100-left-in-localstorage) that 1.0.0 left in localStorage. ([#1](https://github.com/jeeanribeiro/quarkstore/issues/1))
- **Files that the browser refuses.** WebKit does not store a `Blob` or a `File` in a private window. `@quarkstore/localforage`, `@quarkstore/idb-keyval`, `@quarkstore/core` and `quarkstore-idb` reported such a write as saved. It now rejects. ([#2](https://github.com/jeeanribeiro/quarkstore/issues/2))
- **Full disk in Firefox.** `setMany`, `setManySettled` and calls grouped with `batching: 'atomic'` asked for an early commit. When one value of a batch did not fit on the disk, Firefox kept the others and reported success. A batch now leaves the commit to the browser and rolls back as a whole. Only single writes still commit early.

### Fewer requests

- Every read of `@quarkstore/localforage` returns with its result instead of at the end of its transaction, and four `getItem` calls at the same time share a transaction. In WebKit windows each call has its own. In the WebKit build for Windows, three reads on a new page take 20 ms instead of 36 ms, the same as in localForage. A hundred reads at once take 29% less time than in 1.0.0 in Chromium and 14% less in Firefox, and `iterate` is about as fast as in localForage. ([#6](https://github.com/jeeanribeiro/quarkstore/issues/6))

### Types

- CommonJS files compiled with `node16` or `nodenext` can import the types of `@quarkstore/localforage`, such as `LocalForage` and `CompatOptions`. ([#4](https://github.com/jeeanribeiro/quarkstore/issues/4))

### What it costs

- `setMany` of two entries takes 10% to 23% longer than in 1.0.0, and of five entries 4% to 14% longer. That is the price of the rollback on a full disk, and about the speed of idb-keyval 6.3.0. There is no difference from 100 entries on.
- With gzip, `@quarkstore/localforage` grows from 4,985 to 5,462 bytes, `quarkstore-idb` from 2,850 to 2,949 and `@quarkstore/core` from 2,859 to 2,937. `@quarkstore/idb-keyval` shrinks from 812 to 809.

## 1.0.0 · 2026-12-17

- Introduce QuarkStore DB with typed schemas, indexed queries, cursor pagination, transactional updates and migrations. Independent writes remain the default.
- Add commit-aware live queries, React, Vue and Svelte adapters, opt-in Rust compression, the SQLite sync reference server and the development inspector.
- Ship the standalone key-value API, core and four compatibility packages. Check the [migration guide](https://jeanribeiro.dev/quarkstore/migration) for driver, import and add-on boundaries.
- Preserve the DB preview layout and public table names. Test upgrades on a copy before switching an existing database.

## 1.0.0-rc.4 · 2026-12-14

- Fix a missed cross-tab notification when closing a synced store while a write is pending. The local handle closes immediately. Its channel drains accepted writes and releases on completion or rollback.
- Recognize spaced sequence IDs with a common text suffix before probing a range. Reuse a known gap before constructing a key map when possible.
- Snapshot batches into flat arrays. Bypass duplicate tracking for strictly increasing string keys. Preserve independent transactions, validation, atomic rollback and the original data format.
- Add reproducible randomized workloads, quota and interruption tests, cross-tab contention checks and a temporary device test page.

## 1.0.0-rc.3 · 2026-12-14

- Prefer direct gets for widely spaced sequence IDs and recurring sparse ranges. Keep one short-lived key hint per handle and always verify a range before fetching its values.
- Skip redundant small primitive puts within a single atomic batch on plain stores. Keep clone checks, indexed constraints, independent transactions and notifications. Remove duplicate deletes within `deleteMany`.
- Start committing `update` after its final put, and compatible Blob writes after preparation. Keep promises tied to transaction completion.
- Compare three releases on dense, sparse, unique and repeated keys. The public interface, dependency count and storage format are unchanged.

## 1.0.0-rc.2 · 2026-12-13

- Reduce the number of IndexedDB calls for large, dense reads. Preserve input order, missing keys and independent copies for duplicates. Sparse lists can incur one additional key probe.
- Reduce overhead for single requests. Start commit early for synchronous writes when supported, while waiting for transaction completion before resolving. Default isolation remains independent.
- Include a reproducible comparison with RC1 and benchmark separate LZ4, Zstandard and MessagePack WebAssembly modules in the source repository. No changes to the storage format or public API. No Wasm dependency in the package.

## 1.0.0-rc.1 · 2026-12-13

- Typed IndexedDB stores with independent writes, explicit bulk methods and optional atomic microtask batching.
- IndexedDB compatibility entry point for localForage, including existing-only preflight.
- Isolated TTL and LRU caches, commit notifications via BroadcastChannel and local diagnostics.
- ESM, CommonJS, browser globals, declarations, guides and a browser benchmark suite.

Release candidate. Stable release remains subject to the device checks in CONTRIBUTING.md.
