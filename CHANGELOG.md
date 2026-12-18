# Changelog

## Unreleased

- **DB behavior change.** Returning `undefined` from an `update()` callback used to delete the row. It now keeps the stored row without a write, revision or notification. Return `null` to delete the row.
- DB queries and live results now apply every `between()` condition. Even an interval with no bounds requires a valid key. Empty intervals return no rows and a count of zero once index and pagination requirements are met.
- `scan()` still allows indexed ordering and pagination. When a query sorts in memory, missing or invalid sort keys come last in both directions. An index on the sort field omits those rows. Diagnostics and DevTools identify these omissions.
- Descending reads of a single index key now return the correct first row and pages in Firefox, including on compound indexes.
- When equality fixes every field of a single or compound index, reads can use primary key order and skip directly to the requested primary key range. Cursor read diagnostics show how many rows were examined and returned.
- On Node 22.12 or newer, `require()` now loads the same modules as `import` for DB, migrations, Reactive, React, Vue, Svelte, Sync, the Sync server, DevTools and the Wasm JavaScript APIs.
- DB: Transaction callbacks can await scoped reads and generated keys and return a result after commit. A failed write aborts the transaction even when caught. An idle callback or one that resumes from a timer or other task after the native transaction starts aborts the transaction. Use `mode: 'readonly'` for a multi-table snapshot.
- DB: Query several values with `anyOf`, match string prefixes with `startsWith` and index array elements with `multi: true`. Invalid filters and prefixes identify their table, field and value kind. Invalid primary keys in reads, updates and deletes identify their table and value kind.
- DB: Merge a patch with `update` or edit a selection atomically with `updateAll` and `deleteAll`.
- DB: Internal connection and notification names are available as tables. TypeScript rejects reserved public names. DB migrations, Wasm frames and the sync server include Node10 type mappings.
- Sync replays an unconfirmed push before sending a newer edit to the same row, including after reload. Disjoint edits still merge after a lost request. If receipt eviction or server rollback obscures whether a push succeeded, sync asks for review when the two possible histories disagree.
- `start()` and `flush()` now wait for edits committed before the call, including newer edits queued behind a failed push. A successful call can still leave conflicts for review.
- Continuous edits no longer delay scheduled syncs or keep a cycle from pulling. Each cycle sends a row at most once before pulling. Visible tabs with Web Locks share the 250 ms interval between automatic cycles per database. Explicit calls bypass that interval.
- Sync: background timers no longer stall visible tabs. Edits still sync with every tab hidden. Other tabs refresh their pending counts when a push is acknowledged.
- Sync retries use randomized exponential delays. Edits and server hints respect the delay. Explicit sync requests, coming online and returning to a visible page bypass it.
- Sync commits a pull page and its cursor together. Live queries receive at most one notification per page. Empty pages with an unchanged cursor skip the write.
- Visible tabs share an event stream with Web Locks and catch up on reconnect and resume. The client backs off after connection failures and when a stream lasts less than five seconds.
- Sync: omit undefined object properties from replication while preserving them locally. Invalid values now identify the table, key and field.
- Sync checks for unsynchronized rows in read-only transactions at startup and rechecks them by key range while queuing small batches. Invalid existing rows stay local while valid changes flow both ways. Startup reports the error after the cycle and checks those rows again on the next start.
- Sync clients can change endpoints, add a matching user ID or adjust the table list while keeping queued edits and account isolation.
- Sync: isolate status listener errors, return to idle on cancellation and identify configuration mistakes individually.
- Sync server: pulls return the latest change per row across compaction. Clients can request larger pages with `limit`. Event streams report the workspace revision on connection and after each committed batch.
- The sync server updates usage incrementally and caches counts for up to 10,000 workspaces. Receipts store a digest and expire on compaction. Reusing a retained id with different content returns HTTP 409. Quota pressure reclaims eligible files and oldest receipts before refusing a write.
- Sync server: uploads and downloads use indexed chunks. Existing files and partial uploads convert automatically. On downgrade, 1.1.0 can read rows and continue writing, but chunk-only files and compact receipts require another upgrade.
- The sync server allows cross-origin browser clients with `cors` or `QUARK_CORS`. Browsers can cache successful preflights for ten minutes. Idle rate limits expire and logs identify sessions and include the error behind HTTP 500.
- When you call `listen()` without a port, the sync server now picks a free port and skips ports that browsers and `fetch` refuse.
- Malformed requests, including a missing or non-array `operations` field, return HTTP 400. A list larger than `maxBatch` still returns HTTP 413.
- Reactive: `live(db, tables, read)` watches a computed value from one snapshot and suppresses repeated values by identity.
- React: `useQuery` accepts disabled inputs. Both `useQuery` and `useLive` support `keepPrevious`. `useLive` tracks a computation with a dependency list.
- Vue: `useQuery` accepts disabled inputs. Both `useQuery` and `useLive` support `keepPrevious`. `useLive` tracks a getter returning a computation.
- Svelte: `createQuery` also exports as `useQuery` and supports disabled inputs. Both `useQuery` and `useLive` support `keepPrevious`. `useLive` accepts a computation or a readable store of computations.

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
