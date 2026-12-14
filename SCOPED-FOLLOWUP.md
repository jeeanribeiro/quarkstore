# Storage preview verification and optional codec

December 14, 2026. All six scoped packages are local previews. The `quarkstore-idb` RC4 archive remains separate. See the [package guide](site/packages.md) and the [release procedure](RELEASING.md).

## Package changes

| Package | Preview | Evidence |
| --- | --- | --- |
| `@quarkstore/core` | 1.0.0-alpha.2 | Independent writes, abort isolation, concurrent updates, binary data after reopening |
| `@quarkstore/localforage` | 1.0.0-alpha.2 | Reads in both directions, callbacks, blobs and localStorage bytes |
| `@quarkstore/idb-keyval` | 1.0.0-alpha.3 | Native key identity, atomic batches, serialized updates and version changes |
| `@quarkstore/idb` | 1.0.0-alpha.3 | Transaction rollback, index and cursor checks |
| `@quarkstore/dexie` | 1.0.0-alpha.4 | Connection limits, primary keys, live queries and React integration |
| `@quarkstore/wasm` | 0.1.0-alpha.1 | Experimental Rust codec for separate exports or caches |

The full idb-keyval 6.3.0 namespace measured 2,085 minified bytes and 813 gzip bytes. The preview measured 1,729 and 801 respectively. Both measurements use the same ES2020 esbuild configuration with gzip level 9. [The build](scripts/build-scoped.mjs) checks both limits against the pinned original. Tree shaking and existing application code affect individual imports. The Excalidraw adapter still grew by 122 gzip bytes in the Windows run (1,357 to 1,479). The default store can request early commit. Custom providers retain control of their own transactions. Test synchronous update callbacks and unsupported legacy imports before changing providers.

The Dexie export surface measured 31,492 gzip bytes versus 32,818 for Dexie 4.4.7. The connection tracker discards stale weak references before removing older entries. It trims all excess entries after a lower per-instance limit and bounds the fallback path on platforms without weak references. Removal from the list does not close an application's live database handle.

## Phones

The [iPhone report](site/public/scoped/all-device-ios.json) and [Android report](site/public/scoped/all-device-android.json) each passed all **25 checks** on build `1bcf3ed6c8d056f2`. Safari 16.6.2 reported at 21:14:59 UTC and Chrome 158 at 21:14:41 UTC. The reports contain all five module hashes. Each phone ran 14 key-value checks, the connection regression case and 10 database checks. In four independent controls, the canceled key was absent after abort, after another committed write and after closing and reopening. [The test](bench/advanced/all-phone.js) used temporary records. The phones did not benchmark compression or test private browsing, quota pressure or process termination.

## Regression evidence

- Windows desktop Chromium, Firefox and WebKit passed all [279 idb cases](bench/evidence/2026-12-14-scoped/idb-candidate.json) and [951 Dexie cases](bench/evidence/2026-12-14-scoped/dexie-candidate.json). The [combined fixture](bench/evidence/2026-12-14-scoped/all-devices-desktop.json) also passed all 25 checks in each. [Seeded tests](bench/evidence/2026-12-14-scoped/database-differential.json) covered 2,800 comparisons.
- The original [Linux failure](https://github.com/jeeanribeiro/quarkstore/actions/runs/49388198244/job/152004898786) reported four tracked connections with a limit of three. The new candidate passed both original connection tests in three Firefox 153 runs under Ubuntu on WSL. The [first](bench/evidence/2026-12-14-scoped/dexie-candidate-firefox-1.json) and [second](bench/evidence/2026-12-14-scoped/dexie-candidate-firefox-2.json) runs passed 317/317. The [third](bench/evidence/2026-12-14-scoped/dexie-candidate-firefox-3.json) passed 316/317, with two failed assertions in the live-query matrix under concurrent browser activity. The original 200 ms internal wait is unchanged. Keep this result in the evaluation.
- The project checks the lowered cap, missing weak references and delayed cleanup, including whether a caller can still use an evicted handle. Full upstream counts and these extra regressions are separate.

## Optional Wasm package

[The codec](packages/wasm/README.md) keeps its Wasm binary out of the storage packages. It compresses suitable data with LZ4, falls back to raw bytes and adds a versioned header with the original length and checksum. Reuse an instance or a dedicated module worker. Buffer transfer is opt-in. Keep the original application format for interchangeable reads and schema indexes.

Run `npm run wasm:verify` for native Rust tests, an offline npm install, TypeScript checks, Node round trips and browser worker tests. Run `npm run bench:wasm` for the [browser measurements](bench/advanced/codec-browser.js). Each series uses five measured rounds after one warm-up with rotated execution order. The clock includes encoding, a committed IndexedDB write, retrieval and decoding. Verification is outside the timer. Binary fixtures start each turn with a fresh copy to allow transfer. The report records cold startup separately and reports Wasm linear memory capacity rather than peak process memory. With five samples, p95 is the maximum.

The codec measurements cover a synthetic product catalog and high-entropy bytes, from 1 KB to 10 MB. Do not extrapolate desktop results to phones. Keep timing data from runs under concurrent load separate from isolated runs.

## Reproduction

Run `npm run release:check`, `npm run test:upstream -- --full`, the [advanced tests](bench/advanced/README.md) and the [application suite](bench/downstream/README.md). The [published charts](site/databases.md) retain their historical versions. After all new application benchmarks, run `node bench/advanced/verify.mjs --fresh` to check the 113 timing series against the current binaries. The default invocation validates the recorded build digests, desktop and device results and prior reviewed timing data. Availability of a public package name and npm write permissions remain separate checks.
