# QuarkStore package roadmap

Five previews can be installed independently. See the [key-value report](SCOPED-VERIFICATION.md) and [database report](DATABASE-VERIFICATION.md). The release candidate at [jeanribeiro.dev/quarkstore](https://jeanribeiro.dev/quarkstore/) uses the original `quarkstore-idb` archive. Keep that archive available while the scoped packages are evaluated.

| Package | Stage | Supported path | Evidence still needed before recommending a switch |
| --- | --- | --- | --- |
| `@quarkstore/core` | Local alpha | Typed string keys and the RC4 core format | Clean CI, recovery under real storage pressure and representative app benchmarks |
| `@quarkstore/idb-keyval` | Local alpha | All 13 named functions from the 6.3.0 main entry, native keys and custom stores | Review the Excalidraw adapter size and variable timings. The full export surface now beats the original size. Check version changes and denied storage on real devices. |
| `@quarkstore/localforage` | Local alpha | IndexedDB, localStorage, custom drivers, serializer, promises and callbacks | Check real profiles, device recovery and rollback. Audit apps for WebSQL and plugin dependencies before proposing any change. |
| `@quarkstore/idb` | Local alpha | idb 8.0.4 main API with native handles, schema types and async cursors | [Validate more downstream profiles](#idb) |
| `@quarkstore/dexie` | Local alpha | Modern fork of Dexie 4.4.7 with guarded primary-key reads | [Review extensions and performance](#dexie) |

The package names are provisional until the npm owner and write permissions are confirmed. No package needs another scoped package at runtime. An application that uses both core and the localForage preview uses separate database connections. Measure both bundles together if both are imported.

The [December 15 device results](QUALIFICATION.md#physical-device-checks) cover all five storage packages on iPhone Safari 16.6.2 and Android Chrome 158. Both phones passed 32/32 checks. Repeat the earlier Safari abort scenario under backgrounding and storage pressure. Measure mobile performance separately.

## First release

1. Run the [candidate checks](RELEASING.md) from a clean checkout. Compare the compiled modules and type declarations against each target version. Inspect the staged site on mobile and desktop and test each install example from an isolated consumer.
2. Run `npm run test:upstream` and `npm run test:upstream -- --full`. Record every failure and pending case. Resolve public API differences before advertising full compatibility. Preserve the old driver's data on every failure path. Keep unsupported fallback configurations explicit.
3. Rehearse on a copy of each app's data. Read old records, write new ones, reopen with the original dependency and compare keys, counts, structured values, blobs and ordering. Test quota, backgrounding, multiple tabs and recovery. Check that upgrading or rolling back code never silently changes database names.
4. Compare equal transaction guarantees. Measure shipped gzip bytes after tree shaking, initialization, peak memory and p50/p95 for real access patterns. Include cold and warm reads, independent writes, atomic batches, sparse keys, duplicates and contention. Report losses as well as gains.
5. Review each package independently. Verify scope access, versions, license, provenance, checksums and the site. After explicit release approval, publish the reviewed tarball to the candidate tag, reinstall it by name from a clean project and verify the registry digest. Promote to stable separately after testing.

## idb

The preview implements the main idb 8.0.4 API. Preserve the original type declarations and ISC attribution. The [database checks](bench/advanced/README.md) cover idb, tldraw and Workbox. The next decision depends on full-app results in multiple production browsers. Measure explicit transactions, blocked upgrades across tabs and recovery after interruption on real devices. Check both benefits and regressions against the actual dependency version.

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
