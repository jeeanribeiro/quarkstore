# QuarkStore preview qualification

December 15, 2026 · [implementation 24a65d3](https://github.com/jeeanribeiro/quarkstore/commit/24a65d30defbf8f6788c969b9d61229fa84d4960) · [CI](https://github.com/jeeanribeiro/quarkstore/actions/runs/49458463419) · [benchmark jobs](https://github.com/jeeanribeiro/quarkstore/actions/runs/49458484140)

## Decision

Keep the scoped packages in preview. The file batching helper is useful for applications that explicitly accept a shared commit. Individual writes still have independent transactions. A switch of imports alone cannot reproduce the file batching result.

Both workflows completed successfully. Some performance targets remain open. The project does not claim complete equivalence with every version, driver or plugin.

## Physical device checks

On December 15, 2026, both phones ran build `703205d03e4fa1df`. The tested previews were core alpha.3, localForage and idb alpha.4, and idb-keyval and Dexie alpha.6. The [desktop report](bench/evidence/2026-12-15/alpha6-desktop.json) lists the same 11 module and worker hashes. See the [implementation](https://github.com/jeeanribeiro/quarkstore/commit/ba9765bbd4d2ae8d513914259a2bcc7812c23f87) and [CI results](https://github.com/jeeanribeiro/quarkstore/actions/runs/49474156787).

| Physical phone | Browser | Received (UTC) | Checks passed | Raw report |
| --- | --- | --- | ---: | --- |
| iPhone | Safari 16.6.2 | 06:45:12 | 32/32 | [iPhone JSON](site/public/dec15/alpha6-ios.json) |
| Android | Chrome 158 | 06:48:02 | 32/32 | [Android JSON](site/public/dec15/alpha6-android.json) |

Each phone ran the same [32 checks](bench/advanced/all-phone.js). Both preserved the original records after a worker hit a unique index conflict, returned `ConstraintError` and rolled back an invalid compact batch. Both passed the native Blob and File probe, Unicode import, live-query cancellation and React hook checks. The optional Wasm codec, background termination, private browsing, storage pressure and mobile timings were outside this run.

Run `node bench/advanced/verify.mjs --current` after building to check the reports against the matching JavaScript and desktop fixtures. Follow the [device instructions](bench/advanced/README.md#key-value-alpha6) to repeat the tests on a private network.

The [alpha.6 Linux](site/public/dec15/excalidraw-batch-indexed-linux.json) and [Windows](site/public/dec15/excalidraw-batch-indexed-windows.json) file benchmarks are separate desktop measurements. In Windows WebKit, saving 48 files took 46 ms with direct imports and 16 ms with the optional worker. The worker won all 40 pairs. See [measurement details](site/packages.md#excalidraw-file-batches).

## Real applications

The following benchmark tables describe the earlier December 15 build linked at the top of this report.

The following are Linux runner medians in milliseconds. Compare the columns within a row. The Excalidraw fixture runs the pinned file callbacks with synthetic files. It excludes canvas rendering, network sync and image decoding.

| Save 48 files | idb-keyval | Previous preview | Direct replacement | Explicit batch |
| --- | ---: | ---: | ---: | ---: |
| Chromium | 52.9 | 55.1 | 53.7 | 47.8 |
| Firefox | 9 | 6 | 6 | 3 |
| WebKit | 12 | 7 | 7 | 2 |

The four paths use 1,357, 1,480, 1,480 and 1,967 gzip bytes in the selected integration. After four warm-ups each provider ran 40 times in balanced order. Compared with the direct replacement, the geometric mean of median latency ratios fell by 49.7% for saves and 12.0% for loading three times. The 95% paired bootstrap interval for the Chromium save difference includes zero (−15.1 to +3.1 ms). The Firefox and WebKit intervals exclude zero. The invalid-file test preserved the old value and confirmed all 47 other writes for each provider. [File trials](site/public/dec15/excalidraw-batch-linux.json)

The separate [Windows run](site/public/dec15/excalidraw-batch-windows.json) **failed the write promotion budget**. Direct → batch save medians were 8.9 → 4.2 ms in installed Chrome, 10.2 → 4.6 ms in Edge, 18 → 8 ms in Firefox, 131.3 → 129.8 ms in Playwright Chromium and 34 → 730 ms in Playwright WebKit. The last engine favored separate transactions on all 40 trials. Its three-load median improved from 2,247 to 139 ms using the dense helper. Test reads and writes independently. This desktop WebKit timing cannot be transferred to an iPhone.

| JupyterLite 0.8.8, Chromium, 60 pairs | Original p50 | Preview p50 | Original p95 | Preview p95 |
| --- | ---: | ---: | ---: | ---: |
| Change preference and read it back | 151.5 | 133.7 | 173.4 | 150.8 |
| List 90 settings three times | 30.1 | 20.3 | 71.6 | 58.1 |

Workspace restoration moved from 334.3 to 330.0 ms. The initial 12 Chromium pairs had shown a small increase from 329.0 to 335.2 ms. Both engines reopened the preview's preference with the original app. The served storage chunk shrank from 8,705 to 5,207 gzip bytes. [First run](site/public/dec15/jupyterlite-linux.json) and [repeat](site/public/dec15/jupyterlite-repeat-linux.json)

The [initial module test](site/public/dec15/downstream-linux.json) showed a slower Excalidraw library round trip in Chromium, 4.6 to 8.2 ms. The [100-pair repeat](site/public/dec15/downstream-chromium-repeat-linux.json) measured 26.4 to 25.8 ms. That path has no reliable speed advantage.

The extended job rechecked 113 comparisons across current and legacy integrations including tldraw, Workbox, LobeChat and Vue. The tldraw Chromium snapshot increased from 10.3 to 12.0 ms in the extended job and 13.2 to 14.2 ms in the scoped job. Vue sorting on WebKit moved from 2 to 3 ms in one run and 3 to 3 ms in the repeat. A timer reading of zero gives no usable latency ratio.

### Follow-up measurements

The [diagnostics job](https://github.com/jeeanribeiro/quarkstore/actions/runs/49460548828/job/152256234565) repeated the Chromium snapshot with 100 pairs for each condition.

| First column vs second | Median (ms) | p95 (ms) |
| --- | --- | --- |
| [Original vs preview](site/public/dec15/idb-apps-chromium-snapshot.json) | 29.8 → 29.3 | 81.3 → 133.0 |
| [Reversed seeding](site/public/dec15/idb-apps-chromium-snapshot-reversed.json) | 30.5 → 28.7 | 91.1 → 83.9 |
| [Two original bundles](site/public/dec15/idb-apps-chromium-snapshot-control.json) | 33.3 → 29.6 | 115.9 → 90.2 |
| [Previous vs current](site/public/dec15/idb-apps-chromium-snapshot-previous.json) | 30.1 → 30.1 | 81.3 → 129.0 |

The median regression did not recur in these longer samples. Tail latency is unstable even in the control. Review the p95 increases before adopting the preview for latency-sensitive snapshots.

The [native index experiment](site/public/dec15/platform.json) compared 96 index entries in both directions. For 128 KiB records, Firefox needed 28 ms with getAllRecords versus 1 ms with a key cursor. The 48-key dense probe improved Chromium reads from 0.6 to 0.3 ms. Sparse reads took 0.7 vs 0.6 ms. Keep the range probe optional. Only Chromium exposed Storage Buckets in this run. It passed isolation, expiry and eviction checks.

## Size and Rust

The JavaScript sizes use the same full export namespace, ES2020 esbuild minification and gzip level 9 on both sides. The Wasm row measures just the binary on Linux, without the optional loader or worker.

| Package | Gzip bytes | Upstream | Goal below |
| --- | ---: | ---: | ---: |
| Core alpha.3 | 2,859 | — | 2,500 |
| localForage alpha.4 | 4,985 | 9,794 | 4,500 |
| idb-keyval alpha.5 | 809 | 813 | 750 |
| idb alpha.4 | 1,417 | 1,483 | 1,300 |
| Dexie alpha.6 | 31,747 | 32,868 | 30,000 |
| Wasm alpha.2 | 11,364 | — | 11,000 |

For idb-keyval, importing get and set alone costs 505 vs 352 gzip bytes. The five Excalidraw exports cost 571 vs 429 bytes. Both are smaller than the preceding preview. CI checks the full and partial bundles separately. Core and localForage grew by 54 and 38 gzip bytes respectively. No absolute size target has been met.

The Rust build compares scalar, SIMD and three Binaryen configurations. All 3,000 interoperability checks and 3,000 checksum corruption checks passed. The scalar -Oz file shrank from 30,449 to 25,337 uncompressed bytes. SIMD produced 26,113 bytes and did not consistently win. [Build sizes and CPU samples](site/public/dec15/variants-linux.json)

For a 10 MB catalog, native and inline Wasm took 62.2 and 120.2 ms in Chromium, 226 and 234 ms in Firefox, and 146 and 102 ms in WebKit. For 10 MB of pseudorandom bytes, native won in every engine. The codec retained 46,989,312 bytes of linear memory after the largest workload. Its startup and worker timings are recorded separately. The stable frame remains QS version 1. The 750-case laboratory run includes Zstandard, MessagePack and LZ4. Neither Zstandard nor Brotli is a new persistent format. [175 browser measurements](site/public/dec15/wasm-roundtrip-linux.json)

In the [task dispatch experiment](site/public/dec15/responsiveness.json), moving a 10 MB catalog codec round trip to a worker reduced median delay for an unrelated queued task from 29.8 to 3.3 ms in Chromium and from 28 to 1 ms in WebKit. Firefox measured 106 ms inline and a worker delay below timer resolution. These 360 separate measurements quantify scheduling delay, independent of the storage timings.

## Correctness

- The pinned localForage and idb-keyval fixtures passed 878 checks. The idb and Dexie suites passed 279 and 951 tests respectively across Chromium, Firefox and WebKit.
- The original 200 ms reactive matrix passed in all 18 preview sessions on Linux, covering isolated and concurrent Firefox and WebKit. Both implementations were exercised. This is a measured deadline under those test conditions.
- The buffered extension passed 8/8 per engine in temporary on-disk profiles, 8/8 in a WebKit worker and 8/8 in ephemeral WebKit with explicit portable data. The 20,021,118-byte import restored keys and Unicode data and rolled back late conflicts in both directions.
- In the earlier idb-keyval alpha.5 run, [iPhone Safari](site/public/dec15/ios.json) and [Android Chrome](site/public/dec15/android.json) both passed 30/30 for build `138ee06f3e329990`. Both observed native Blob and File persistence. The ephemeral WebKit profile on Windows failed the native capability probe. Portable blobs require matching readers.
- Four million randomized operations ran across fake-indexeddb, Chrome and Firefox. The resilience and 27-scenario full storage matrix jobs completed. The primary 15-round benchmark passed the existing gate on all three engines. QuarkStore's explicit auto-batching mode used shared rollback for that comparison.

## Performance decisions

The [Linux assessment](site/public/dec15/assessment-linux.json) collects 211 paired comparisons from 29 reports. These include repeats, control groups and previous releases. Twelve comparisons showed a median more than 5% slower. One of those 12 had a positive lower bound in its 95% paired bootstrap interval, the Chromium snapshot in the scoped job. The independent 100-pair follow-up did not reproduce that shift. The intervals describe each comparison separately, without adjustment for the number of workloads. They do not establish universal parity.

## Reproducing the results

Follow the [verification guide](bench/advanced/README.md) from a full clone. Run `npm run release:check` and `npm run wasm:verify`. In the IndexedDB benchmarks workflow, enable both scoped and extended. The raw samples preserve provider order. The performance budget permits at most 5% median slowdown per browser when median latency improves by at least 10% overall, using an equal-weight geometric mean across engines. Run `npm run bench:assess -- site/public/dec15/excalidraw-batch-linux.json` to recompute ratios and paired bootstrap intervals.

The first local website run closed a Firefox page during navigation. All three isolated repeats passed. The full CI matrix also passed. Retain the initial observation when investigating host contention.
