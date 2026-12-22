# QuarkStore questions and answers

## What is QuarkStore?

QuarkStore is a family of JavaScript and TypeScript packages for storing data in the browser. Its database, `@quarkstore/db`, runs directly on IndexedDB. It supports typed tables, compound and multi-entry indexes, cursor pagination, schema migrations, read-only snapshots and atomic transactions.

## What changed in 2.0.0-rc.1?

Returning `undefined` from an `update()` callback now keeps the row. Return `null` to delete it. DB applies every range filter. Sync uploads untracked rows at startup and can ask for review after a lost push reply. [Read the upgrade guide from 1.1.0](./release-2-0.md).

## Which package should I install?

Use `npm install @quarkstore/db` for a new project with indexed records. For a small string-keyed store, use `@quarkstore/core`. Choose `quarkstore-idb` when you need its cache or notification modules. The separate `@quarkstore/idb` package implements the idb API. [Compare package interfaces](./packages).

## How do I keep two tabs or devices up to date?

For a DB query or a value computed across several tables, [subscribe with `@quarkstore/reactive`](./platform/reactive) to receive new results after writes commit. For a string-key store, [`quarkstore-idb/sync`](./api#sync) tells other tabs on the same origin to reread changed keys.

For cross-device replication, [@quarkstore/sync](./platform/sync) provides an optional client and a single-instance Node.js and SQLite server. Configure authentication and workspace permissions before using real data. The public conflict demo simulates both devices locally.

## Does it work offline without a server?

Yes. Local reads and writes need only IndexedDB. The browser controls storage quota and eviction. Reloading an entire app offline also requires the application to make its own assets available offline. Keep an independent backup of important records.

## Can QuarkStore replace Dexie, idb, localForage or idb-keyval?

There are separate compatibility packages for all four. The typed DB has its own schema and query API. Review [tested versions and limits](./databases) and [migration steps](./migration). Keep the original database, export WebSQL data first and test add-ons separately. The Dexie adapter targets the Dexie 4.4.7 main API. Dexie Cloud requires separate evaluation.

## Will a failed write roll back other writes?

Independent writes have independent outcomes. An explicit batch or transaction rolls back as a unit. You can await generated keys, reads and writes on `tx`. A failed write still aborts the transaction if you catch it. Keep network requests, timers and outer database calls outside the transaction. [See the transaction API](./platform/db#tables-and-writes).

## Which browsers and frameworks were tested?

The candidate passed 226 browser tests across Chromium, Firefox and WebKit on Windows 11. See [candidate test coverage](./release-2-0.md#candidate-test-coverage) for the browser versions and where reports would help most.

Earlier releases were tested in Chromium, Firefox, WebKit, Chrome and Edge on desktop. For 1.1.0, physical Android Chrome and iPhone Safari each passed ten functional checks. Specific operating systems, private modes and quotas vary. The optional bindings cover [React 18 and 19](./platform/react), [Vue 3](./platform/vue) and [Svelte 5](./platform/svelte). The DB can also run in a worker. During server rendering, defer storage access to the client.

## How large is QuarkStore DB?

DB 2.0.0-rc.1 measures 10,073 bytes after esbuild minification and gzip, or 11,756 bytes with live queries. The DB has no runtime dependencies. Wasm, UI adapters, the sync client and DevTools are separate imports. [Compare bundle sizes](./db-benchmarks).

## Is it faster than Dexie?

It depends on the workload. Across 99 desktop comparisons using 1,000 records, **QuarkStore DB 2.0.0-rc.1** had 20.9% lower geometric mean latency. Reads of consecutive keys and updates account for most of that. Excluding consecutive reads, updates that repeat a stored value and timings near the clock’s resolution reduced the advantage to 6.6%. In two cases, both reading scattered keys in Firefox, latency was more than 5% higher. The [benchmark lab](./db-benchmarks) lists every case and keeps the 1.0 measurements separate.
