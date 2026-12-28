# QuarkStore 2.0.1

December 27, 2026 · [Changelog](https://github.com/jeeanribeiro/quarkstore/blob/main/CHANGELOG.md) · [2.0.0 release](https://github.com/jeeanribeiro/quarkstore/releases/tag/v2.0.0) · [2.0.0 verification](https://github.com/jeeanribeiro/quarkstore/blob/main/VERIFICATION.md#platform-200)

Read related rows and totals in one call, keep them up to date on screen and sync with the Postgres database you already have. 2.0.1 fixes a file that could block a table in private windows and live results that stayed behind after a slow read.

**On 2.0.0?** [Install 2.0.1](#upgrade-from-2-0-0). Your code and the data on devices stay as they are.

**On 1.1.0? Check two things before you upgrade an existing app.** An `update()` callback that returns `undefined` now keeps the row instead of deleting it. Sync uploads existing rows when you add it.

Upgrading from 1.0? Start with the [1.1.0 upgrade guide](./release-1-1.md) for indexes, migrations and sync recovery.

## What is new in 2.0

- **[Related rows](./platform/db#related-rows).** Read a list of tasks with their users, labels and latest comments in one call.
- **[Sums and groups](./platform/db#counts-sums-and-groups).** Count, add up and group rows without loading them into memory.
- **[Live results](./platform/reactive).** Both stay up to date on screen. After a small edit they change by the difference, without another look at the table.
- **[Conditions in JavaScript](./platform/db#conditions-in-javascript).** `filter` handles what no index can answer.
- **[Sync with Postgres](./platform/sync#postgres-server).** Connect the tables that your other programs use, and keep using them with SQL.
- **[Rules for each row](./platform/sync#who-can-read-and-write).** Decide who reads and writes what, on both servers.

None of them needs a change in existing code or in the data on devices. The rest of this page covers what can change when you upgrade.

## Upgrade from 2.0.0

2.0.1 keeps the API, the format on disk and the Sync protocol. Install the platform packages that you use together, because each of them needs the same version of DB.

```sh
npm install @quarkstore/db@2.0.1 @quarkstore/reactive@2.0.1 @quarkstore/react@2.0.1 @quarkstore/sync@2.0.1
```

- **Files in private windows.** WebKit, the engine of Safari, does not store a `Blob` or a `File` in a private window. On 2.0.0 such a write could stay without an answer and block its table until the page was loaded again. It now rejects and the database keeps working. Handle the error where your app saves files. [Read how the database sends files](./platform/db#files-and-callbacks-in-webkit).
- **Live results after a slow read.** On 2.0.0, a live query waited for as long as its last read took before it read the next change, such as an edit in another tab. If the browser suspended the page during that read, the wait could last minutes. It is now one second at most.
- **Transactions with a callback** send fewer requests. In WebKit for Windows, saving two rows in one took 82 ms instead of 125 ms.
- **DB grows by 0.5 KB** after minification and gzip. See the [sizes](#bundle-sizes).

Core, `quarkstore-idb` and the localForage and idb-keyval adapters have fixes of their own in 1.0.1. If you use one of them, [read what could get lost](https://github.com/jeeanribeiro/quarkstore/blob/main/CHANGELOG.md#101--2026-12-28) in 1.0.0 and how to copy back values that the localForage adapter left in localStorage.

To return to 2.0.0, restore the previous manifest and lockfile and run `npm ci`.

## Upgrade from 1.1.0

If you run the Sync server, [back up its database with the current CLI](#upgrade-the-sync-server) before installing 2.0 on the server. Save your current manifest and lockfile so you can go back.

Upgrade the platform packages you use together. For example, for an app with DB, live queries, React and Sync, use one install.

```sh
npm install @quarkstore/db@2.0.1 @quarkstore/reactive@2.0.1 @quarkstore/react@2.0.1 @quarkstore/sync@2.0.1
```

Substitute `@quarkstore/vue@2.0.1` or `@quarkstore/svelte@2.0.1` for React as needed. Include `@quarkstore/devtools@2.0.1` if you use it. Keep development dependencies in their existing group.

Wasm has its own version. Its JavaScript entry points now support `require()` on Node 22.12 and newer, and `/frames` has a Node10 type mapping. If you use Wasm, install it alongside the other packages.

```sh
npm install @quarkstore/wasm@1.1.0
```

The string-key packages move to 1.0.1, as described [above](#upgrade-from-2-0-0). The idb and Dexie adapters stay at 1.0.0. If you tried the release candidate, install the versions above in its place.

## Check every update callback

In 1.1.0, returning `undefined` deleted the row. Forgetting a return on one branch could delete data. Now `undefined` keeps the stored row, discards changes to the callback argument and skips the write, revision and notification. Return `null` to delete.

```js
// 1.1.0 deleted completed tasks. 2.0 keeps them.
await db.tasks.update(id, (task) => (task.status === 'done' ? undefined : task))

// In 2.0, delete completed tasks explicitly.
await db.tasks.update(id, (task) => (task.status === 'done' ? null : task))
```

On 1.1.0, if the callback returns `null`, `update()` rejects with a `TypeError` and leaves the row unchanged. No callback return value deletes a row on both versions, so use `delete(key)` in shared code, for example `await db.tasks.delete(id)`.

Search for `.update(` on tables and transaction handles. Follow callbacks passed by name and check early returns, fallthrough and helpers that mutate the row without returning it. TypeScript accepts `undefined` in the return type, so a clean build cannot tell you which callbacks meant to delete. Temporarily wrap callbacks in development to see which paths return it.

```js
function traceUpdate(change) {
  return (row) => {
    const result = change(row)
    if (result === undefined) console.trace('update returned undefined')
    return result
  }
}

await db.tasks.update(id, traceUpdate(editTask))
```

Run this on a test copy. The wrapper passes the result through, so on 1.1.0 it still allows a deletion. For each trace, return the edited row to save it, `null` to delete it or `undefined` to skip it on 2.0.

## Check queries, transactions and table names

- **Range filters.** If you build queries in steps, check every `between()`, including repeated filters on one field. All intervals now apply to reads and live results. Even `between('due', undefined, undefined)` requires a valid IndexedDB key in `due`. Omit the call when an inactive filter should include tasks without a due date. Test empty intersections and counts.
- **Optional sort fields.** Test ascending and descending results with missing and invalid keys. In-memory sorts put those rows last in both directions. An index on the sort field omits them, even with `scan()`. Check `explain().requires` and the chosen index.
- **Caught writes.** A failed write aborts the whole transaction even if the callback catches the error. Look for catches that try to continue after a failed insert. Handle failure outside the transaction and test that earlier writes roll back.
- **Asynchronous callbacks.** Once the native transaction starts, an idle callback or one that resumes from a timer or another task aborts it. Move timers and network requests outside. Await reads, writes and generated keys on the supplied `tx`.
- **Table names.** TypeScript now rejects names beginning with `$`, the name `then` and names that collide with public database members. Check schema declarations and generated names. If a stored table needs renaming, plan and test a migration on a copy.

## Check the Sync client

Before enabling Sync on an existing database, review `tables` and the contents of each selected table. A writer uploads untracked rows at startup, including rows created before you attached Sync. The first manual flush also checks them. An invalid row stays local while valid changes flow both ways. Fix the reported row and start again.

`start()` and `flush()` wait for edits committed to active tables before the call, including edits behind a failed push. They can succeed with conflicts. Check `await sync.conflicts()` before telling the user every edit was accepted. Edits made during the call can still be pending.

Object properties set to `undefined` stay local and count as absent on the wire. Use a JSON value such as `null` if other devices need an explicit value.

After a lost reply, the client retries the original push before sending a newer edit to that row. If the server has lost the receipt, the client may be unable to tell whether the first push succeeded. It merges from both possible starting points and asks for review unless both merges succeed and agree. Compare `base` with `alternative` when present. See [Offline operations in the Sync README](../packages/sync/README.md#offline-operations).

A tab that still runs 1.1.0 after you deploy 2.0 shares the database and the queue with the new tabs. If a new tab loses a reply, the old tab does not know about that attempt and can record a conflict between your own versions. Both versions stay in the conflict for review. Ask people to reload old tabs.

In 1.1.0 a remote document whose primary key field differed from the key of its row stopped every pull with `Remote primary key mismatch`. 2.0 keeps the device’s own row, records a conflict whose `fields` include the primary key and syncs everything else. Choose `'local'` or pass a document that carries the key of its row. 1.1.0 clients on the same workspace still stop at such a row.

## Upgrade the Sync server

**Before installing 2.0 on the server, back up the SQLite database with the CLI that matches the running server.** For a 1.1.0 server, point `QUARK_DB` at the server file and run `npx --no-install quarkstore-sync backup snapshot.sqlite` from the 1.1.0 installation. Test the backup on a separate database.

2.0 converts receipts and uploads as soon as it opens the file. Its `backup` command also converts a 1.1.0 database before copying it.

You can upgrade the server first and roll out clients in stages, or upgrade clients first. Update every client before you add `tables` with rules or connect a table of Postgres. The server then answers clients from 1.1.0 with HTTP 426, and their edits wait on the device.

- Check custom clients for malformed requests. A missing or non-array `operations` field now returns HTTP 400. A batch over `maxBatch` still returns 413. The default rises from 64 to 500 operations. Set `maxBatch: 64` if other code relies on the previous limit.
- Retry the same operation with the same ID, table, key and value. Reusing a retained ID with different content returns HTTP 409. Give a new edit a new ID.
- Compaction removes receipts after the retention period (42 days by default). Quota pressure can reclaim the oldest receipts sooner. Keep the conflict review path available even for recent edits.

## Go back to 1.1.0

Restore the previous application code, manifest and lockfile together and run `npm ci`. Check any callbacks you keep. In 1.1.0, `undefined` deletes the row and `null` is invalid. To pin the earlier versions for the example app manually, use the following command.

```sh
npm install --save-exact @quarkstore/db@1.1.0 @quarkstore/reactive@1.1.0 @quarkstore/react@1.1.0 @quarkstore/sync@1.1.0
```

Return any other platform packages to 1.1.0 and Wasm to 1.0.0. Use the last saved Sync configuration. The latest edit stays at the queue key used by 1.1.0. After a lost reply and a further edit, that client can ask you to resolve a conflict between your own versions. Review the local version before choosing.

Back up the server again before switching versions. A test on one SQLite file followed 1.1.0 → 2.0 → 1.1.0 → 2.0.

| Data                                     | What happened                                                                                                                                                       |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rows and cursors                         | Rows remained correct at every step. Devices caught up from any cursor.                                                                                             |
| Files completed before the first upgrade | The old server could still read them.                                                                                                                               |
| Files uploaded on 2.0                    | The old server returned 404 until the same bytes were uploaded again or the server was upgraded again.                                                              |
| Partial uploads                          | Transfers restarted from zero on 1.1.0.                                                                                                                             |
| Repeated uploads                         | Uploading the same bytes on 1.1.0 worked. After the second upgrade each file appeared once and the usage count was exact.                                           |
| Push receipts                            | The old server could not see the receipts of 2.0. A retry there can leave the original outcome uncertain, as described under [Sync client](#check-the-sync-client). |

## Test coverage

### 2.0.1

These checks ran on December 27, 2026, on Windows 11 with Node 24.13.

- With coverage enabled, 714 tests passed in the unit suite, including 616 in the platform suite.
- 252 browser tests passed across Chromium 151, Firefox 153 and WebKit 26.5. Three more were skipped in Firefox or WebKit, which cannot set up their conditions. The installed Chrome 159 and Edge 159 also passed the 85 tests that Chromium runs.
- The published packages and the new ones opened the same databases in Chromium, Firefox and WebKit, first in turns and then in two tabs at once. They read the same values and lost no edit. This covers DB 2.0.0 and 2.0.1, and Core, `quarkstore-idb` and the localForage and idb-keyval adapters 1.0.0 and 1.0.1.
- The test suites of localForage and idb-keyval passed in the three browsers.
- In a [comparison with 2.0.0](https://github.com/jeeanribeiro/quarkstore/tree/main/bench/evidence/2026-12-27#db-201-compared-with-200), 2.0.1 took as long in Chromium, Firefox, Chrome and Edge. In a WebKit window, a transaction that reads two rows and saves both took 77 ms instead of 111 ms.
- On December 28, an iPhone with Safari 16.6 [ran 2.0.1 next to 2.0.0](https://github.com/jeeanribeiro/quarkstore/tree/main/bench/evidence/2026-12-28) in a normal window. The page spent 30 seconds in the background during a read. The next edit then showed after 1.0 s instead of 29.1 s. Twenty new localForage stores opened at once kept every value with 1.0.1. With 1.0.0, 8 were missing.

### 2.0.0

The checks on this computer ran on Windows 11 with Node 24.13.

- With coverage enabled, 681 tests passed in the unit suite, including 609 in the platform suite.
- All 241 browser tests passed across Chromium 151, Firefox 153 and WebKit 26.5 as shipped with Playwright 1.62.1. The installed Chrome 159 and Edge 159 also passed the 81 tests that Chromium runs.
- An iPhone with Safari 16.6 and an Android phone with Chrome 159 each passed [21 checks](./db-benchmarks#device-checks) of queries, transactions, live results, migration, workers and Sync. Each phone received the rows and the file that the other one sent.
- The [Sync reliability tests](https://github.com/jeeanribeiro/quarkstore/tree/main/bench/db#sync-reliability) passed in the three browsers. They ran ten rounds of ten faults, such as a lost reply, a closed tab and a restored server. Up to 20 tabs sent 100,000 edits in Chromium, 20,000 in Firefox and 1,000 in WebKit. Two devices exchanged edits for 30 minutes in Chromium and 15 in Firefox while replies got lost. Each run compares the devices with the expected rows and checks SQLite integrity.
- In those three browsers, a 1.1.0 tab and a 2.0 tab shared one database against both server versions. Every edit arrived, or stayed in an open conflict when a tab lost a reply.
- The unit suite repeats pushes after a lost request or a lost reply, with the receipt intact, compacted, evicted by quota or gone after a server rollback to 1.1.0. Each edit arrives or waits in an open conflict with both versions.
- One SQLite file went through 1.1.0 → 2.0 → 1.1.0 → 2.0, as shown in the rollback table above.
- In about 3,000 random queues on full workspaces, half of them on a 1.1.0 server, no edit that would have fit stayed behind.
- The [comparison with Dexie](./db-benchmarks) covers 99 cases in five desktop browsers. 2.0 took over 5% longer in six of them. A [second comparison](./db-benchmarks#related-rows-and-live-results) covers related rows, totals and live results, also on the two phones.
- Release dry runs used the public registry with npm 11.8 and npm 10.5.

### Coverage limits and further verification

- **Browsers and devices.** The tests have not run in Safari on a Mac. Playwright’s WebKit ran on Windows here, and CI also runs it on macOS and Linux. Both phones ran 2.0.0 with 21 checks and one comparison. Of 2.0.1, the iPhone ran only the checks of its fixes, not yet in a private window, and the Android phone ran nothing. Neither ran the rest of the suite or Sync timings.
- **Applications.** All data in these tests is synthetic. Reports from applications in use would help most.
- **CI and Docker.** For 2.0.1, check the [workflow runs](https://github.com/jeeanribeiro/quarkstore/actions/workflows/ci.yml) for the exact commit under review. The [run on the 2.0.0 release commit](https://github.com/jeeanribeiro/quarkstore/actions/runs/52003815042) passed on Linux, Windows and macOS, each with the 681 unit tests and the 241 browser tests. Its Linux job also builds and starts the Sync Docker image.
- **Benchmarks.** The benchmark pages keep the measurements for the versions they name. Local Sync timings depend on the engine, operating system and workload.

## Bundle sizes

These are bytes after esbuild minification and gzip. DB counts `database` and `table`, with all that tables, queries and transactions do. Related rows and totals only reach the bundle of an app that imports `include` or `summarize`. The rows of React, Vue and Svelte include the live queries and leave out DB.

<!-- prettier-ignore -->
| Bundle | 1.1.0 | 2.0.1 |
| --- | ---: | ---: |
| DB | 6,921 | 11,789 |
| DB + live | 8,428 | 13,926 |
| DB + related rows | – | 14,980 |
| DB + totals | – | 13,755 |
| DB + live, related rows and totals | – | 18,559 |
| Sync client | 7,083 | 11,635 |
| React | 1,956 | 2,607 |
| Vue | 2,035 | 2,613 |
| Svelte | 1,981 | 2,558 |
| DevTools | 1,858 | 2,104 |

Removing one declaration at a time attributed about 1.3 KB of DB to the query engine (`anyOf`, `startsWith`, multi-entry indexes, primary key range seeks, all `between()` conditions, `updateAll` and `deleteAll`). Awaited transactions accounted for about 0.3 KB. Checking a page before chaining its requests, with the `serial` option and its diagnostic, took another 0.37 KB. Reopening a connection that the browser closed, naming a value that cannot be stored and isolating listeners took 0.36 KB together. Conditions in JavaScript with batched reads, the replaced version of each row in notifications and schema errors that say what to change took 1.2 KB together. The rest went to index options, validation messages and cross-tab notifications. In 2.0.1, sending files alone in WebKit windows and leaving out requests in callbacks took 0.5 KB.

In the Sync client, replaying the exact operation accounted for about 0.55 KB, uploading existing rows 0.33 KB and document validation 0.38 KB. The automatic cycle took 0.31 KB in place of a 0.23 KB `flush`. Connectivity and the shared event stream added 0.32 KB and configuration changes 0.12 KB. The subsequent handling of uncertain retries added 0.36 KB. Growing batches, skipping the pull after an undisturbed push and handling a full workspace added 0.38 KB. Refused edits, changes of access and the error messages of the server added 1.1 KB. These are marginal costs after gzip, so they do not add up exactly.
