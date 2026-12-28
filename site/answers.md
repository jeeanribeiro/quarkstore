# QuarkStore questions and answers

## What is QuarkStore?

QuarkStore is a family of JavaScript and TypeScript packages for storing data in the browser. Its database, `@quarkstore/db`, runs directly on IndexedDB. It supports typed tables, compound and multi-entry indexes, related rows, sums and groups, cursor pagination, schema migrations, read-only snapshots and atomic transactions. Results can stay up to date on screen after each write.

## What changed in 2.0.1?

A write with a file no longer blocks a table when WebKit refuses the file, as it does in private windows. The write rejects and the database keeps working. Live results no longer stay behind after a slow read, for example when the browser suspended the page. The string-key packages fix values that could get lost, in [version 1.0.1](https://github.com/jeeanribeiro/quarkstore/blob/main/CHANGELOG.md#101--2026-12-28).

2.0 brought the new features. Queries can include related rows and compute sums and groups, also live. Sync has a Postgres server and rules for who reads and writes each row. Returning `undefined` from an `update()` callback now keeps the row. Return `null` to delete it. DB applies every range filter. Sync uploads untracked rows at startup and can ask for review after a lost push reply. [Read the upgrade guide](./release-2-0.md).

## Which package should I install?

Use `npm install @quarkstore/db` for a new project with indexed records. For a small string-keyed store, use `@quarkstore/core`. Choose `quarkstore-idb` when you need its cache or notification modules. The separate `@quarkstore/idb` package implements the idb API. [Compare package interfaces](./packages).

## Does it have joins and aggregates?

[`include`](./platform/db#related-rows) adds the rows that belong to each result, by a stored key, a list of keys or the other way round. [`summarize`](./platform/db#counts-sums-and-groups) returns counts, sums, averages and extremes, for all rows or in groups. Both can be [live](./platform/reactive). A query cannot filter by a field of a related row. Read the related keys first and pass them to `anyOf`.

## How do I keep two tabs or devices up to date?

For a DB query, a total or a value computed across several tables, [subscribe with `@quarkstore/reactive`](./platform/reactive) to receive new results after writes commit. For a string-key store, [`quarkstore-idb/sync`](./api#sync) tells other tabs on the same origin to reread changed keys.

For cross-device replication, [@quarkstore/sync](./platform/sync) provides an optional client and two Node.js servers. One keeps its data in a SQLite file. The other connects tables of your Postgres database, which other programs keep using with SQL. Configure authentication and workspace permissions before using real data. The public conflict demo simulates both devices locally.

## Does it work offline without a server?

Yes. Local reads and writes need only IndexedDB. The browser controls storage quota and eviction. Reloading an entire app offline also requires the application to make its own assets available offline. Keep an independent backup of important records.

## Can QuarkStore replace Dexie, idb, localForage or idb-keyval?

There are separate compatibility packages for all four. The typed DB has its own schema and query API. Review [tested versions and limits](./databases) and [migration steps](./migration). Keep the original database, export WebSQL data first and test add-ons separately. The Dexie adapter targets the Dexie 4.4.7 main API. Dexie Cloud requires separate evaluation.

## Will a failed write roll back other writes?

Independent writes have independent outcomes. An explicit batch or transaction rolls back as a unit. You can await generated keys, reads and writes on `tx`. A failed write still aborts the transaction if you catch it. Keep network requests, timers and outer database calls outside the transaction. [See the transaction API](./platform/db#tables-and-writes).

## How do I test code that uses it?

Import `fake-indexeddb/auto` in a Node test and use the database as usual. The [testing guide](./platform/db#tests-without-a-browser) has a complete example and lists what still needs a real browser.

## Which browsers and frameworks were tested?

Version 2.0.1 passed 252 browser tests across Chromium, Firefox and WebKit. With 2.0.0, an iPhone with Safari 16.6 and an Android phone with Chrome 159 each passed [21 functional checks](./db-benchmarks#device-checks). The iPhone also ran [the fixes of 2.0.1](https://github.com/jeeanribeiro/quarkstore/tree/main/bench/evidence/2026-12-28). See [test coverage](./release-2-0.md#test-coverage) for the browser versions and where reports would help most.

Specific operating systems, private modes and quotas vary. The optional bindings cover [React 18 and 19](./platform/react), [Vue 3](./platform/vue) and [Svelte 5](./platform/svelte). The DB can also run in a worker. During server rendering, defer storage access to the client.

## How large is QuarkStore DB?

DB 2.0.1 measures 11,789 bytes after esbuild minification and gzip, or 13,926 bytes with live queries. [Related rows](./platform/db#related-rows) add 3.2 KB and [totals](./platform/db#counts-sums-and-groups) 2.0 KB to an app that imports them. The DB has no runtime dependencies. Wasm, UI adapters, the sync client and DevTools are separate imports. [Compare bundle sizes](./db-benchmarks).

## Is it faster than Dexie?

It depends on the workload. Across 99 desktop comparisons using 1,000 records, **QuarkStore DB 2.0** had 25.2% lower geometric mean latency. Reads of consecutive keys and updates account for most of that. Excluding consecutive reads, updates that repeat a stored value and timings near the clock’s resolution reduced the advantage to 7.4%. Six cases took 5% to 8% longer, five reads of 50 rows in Firefox and a batch of writes in a Chrome worker.

The difference is larger for [live results with related rows](./db-benchmarks#related-rows-and-live-results). With 500 tasks in Chromium, an edit reached the result in 0.5 to 0.6 ms. Dexie took 1.2 to 3.0 ms with one live query per task and about 29 ms with one for the whole list. [On two phones](./db-benchmarks#on-phones) the edit took 2 to 10 ms, against 4 to 31 ms and 145 to 336 ms. Adding up a whole table takes longer than loading it with Dexie. The [benchmark lab](./db-benchmarks) lists every case and keeps the 1.0 measurements separate.
