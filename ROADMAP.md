# QuarkStore roadmap

The [2.0 upgrade guide](site/release-2-0.md) covers the changes since 1.1.0. The [1.1.0 upgrade guide](site/release-1-1.md) covers skipped schema versions, live queries during sustained writes and recovery after a server restore. The [public catalog](https://jeanribeiro.dev/quarkstore/platform/packages.json) lists stable versions, exports, dependencies and downloads.

## Priorities after 2.0

- **DB and Reactive.** Related rows, totals and their live results are part of 2.0 and [were measured on an iPhone and an Android phone](site/db-benchmarks.md#on-phones). Next, measure them in Safari on a Mac, collect feedback from real applications and read the totals of a whole table faster. Full-text search and encryption at rest are open questions. Preserve committed results, page refill, transaction isolation and the size budgets.
- **Key-value packages.** Compare point reads with bounded range probes under sparse, dense and mixed keys. Keep the small import paths and caller-owned transactions intact. Check rollback when an invalid entry follows valid entries.
- **Frameworks.** Keep server imports safe and test hydration, cleanup and subscription reuse against supported framework versions.
- **Sync.** Run the Postgres server with real applications and hosted databases, and extend the coverage of long interruptions, retention and changes of permission. Keep the SQLite server reproducible locally.
- **Developer tools.** Keep the inspector opt-in and protect record contents by default. Maintain a machine-readable catalog, source examples and reference material for coding assistants.

## Compatibility

Use the [key-value report](SCOPED-VERIFICATION.md), [database report](DATABASE-VERIFICATION.md) and [physical-device records](QUALIFICATION.md#physical-device-checks) as historical baselines. Recheck the exact target version and consumer before recommending a switch.

## idb

The adapter implements the main idb 8.0.4 API. Preserve the original type declarations and ISC attribution. The [database checks](bench/advanced/README.md) cover idb, tldraw and Workbox. The next decision depends on full-app results in multiple production browsers. Measure explicit transactions, blocked upgrades across tabs and recovery after interruption on real devices. Check both benefits and regressions against the actual dependency version.

## Dexie

Keep the Apache-2.0 attribution, reproduce the pinned upstream test suite and benchmark the fork against the unmodified build whenever the source version changes. The primary-key optimization must retain the full cursor path for hooks and middleware. Measure sparse queries separately from dense queries on real Safari. Validate cloud and extension compatibility in separate projects. Test applications using an older Dexie major against their current baseline before considering any adoption proposal.

## Rust and WebAssembly experiments

Keep the original providers able to read data written through the migration packages. Encoding values behind the same API would change the stored format and could break indexes or rollback. Evaluate optional compression first for large exports and explicitly managed caches.

The [RC2 codec lab](https://jeanribeiro.dev/quarkstore/lab) measured the full write and read cycle for a synthetic 10 MB catalog over five rounds after warm-up. Chromium medians were 80.6 ms with structured clone, 128.7 ms with UTF-8 JSON, 132.9 ms with LZ4 and 137.6 ms with Zstandard. In Firefox the same comparison took 292, 202, 279 and 420 ms. The LZ4 and Zstandard modules added 10,353 and 134,514 gzip bytes respectively. These measurements predate the scoped packages.

The [optional codec](packages/wasm/README.md) now includes a reusable Rust instance and a worker. Use `npm run bench:wasm` for comparisons with structured clone, UTF-8 and browser gzip in a worker. Measure time to first use, p50 and p95 for the entire operation, main-thread stalls, memory and bytes. Include incompressible data, cold starts and physical phones. Verify a round trip and reopening with the original app before proposing a change.

## Downstream contributions after publication

Rank active repositories by direct dependency use, supported calls, maintainers' contribution policies, user impact and reproducible gains. Use popularity to prioritize evaluation within that set. A lockfile reference alone is insufficient evidence of a migration opportunity.

For each candidate, record the repository revision, dependency version, import sites, data format, supported browsers and test commands. Run the original app and the proposed change on the same fixtures. Measure production bundle size and app-specific latency, including any regressions. Stop if the change requires an unreviewed migration, removes a required capability or has no demonstrated benefit.

Review existing issues and contribution rules. Discuss substantial dependency changes with maintainers when requested. Disclose the QuarkStore affiliation, include the benchmark and rollback instructions, and keep the diff focused. Submit an individual PR only after explicit authorization. No automated mass submissions.
