# QuarkStore 1.0 measurements

## Compatibility

[Desktop checks](stable-desktop.json) cover 32 behaviors on each of Chromium, Firefox and WebKit. These are browser runs on Windows. The physical phone reports from December 15 reference alpha builds and remain bound to their original digests. The compiled Dexie singleton key includes the package version. Changing that one marker back in memory reproduces the historical digest exactly. The verifier independently checks the current bytes against the new desktop run.

## Can DB optimizations help idb-keyval?

The [experiment](../../db/keyval-transfer.mjs) bundles the v1.0.0 reader and the candidate against the same unmodified dependencies. Fetch the v1.0.0 tag before running it. The files below contain timings in milliseconds, browser versions and bundle hashes. Every case used six warm-up pairs and 40 alternating measured pairs. Samples come from a development laptop with other work in progress. Treat these as directional results. The artifacts on npm contain the control.

### Completing a group on its last request

[Raw samples](keyval-transfer.json). The DB can observe requests in issue order. Transferring that idea to general-purpose `getMany` increased the esbuild minified and gzipped entry from 409 to 533 bytes. Tree-shaken get and set stayed at 509 bytes. The full export bundle grew by 123 bytes. With 64 ascending integer keys, mean time rose 4.0% in Chromium and fell 10.6% in Firefox and 0.2% in WebKit. Sparse and repeated keys showed different results. Retain the default implementation and its caller-owned transaction behavior.

### Dense numeric keys in the optional batch entry

The published `getManyDense` checks distinct strings before it reads a range. The experiment recognizes runs of ascending consecutive safe integers in stores owned by the library. An exact bounded key check guards the value read. A fractional key can exist between two integers. If the keys differ, request the original keys individually in the same transaction. Keep existing fallbacks for duplicates, sparse arrays, custom providers and invalid keys.

A [separate numeric implementation](keyval-dense.json) cost 131 additional gzip bytes. [Reusing the existing probe](keyval-reuse.json) cost 70 extra bytes, from 690 to 760 bytes for this standalone import. The main module has no import of this code.

| 64 consecutive integers | 1.0 mean | Shared probe mean | Latency change | Wins |
| --- | ---: | ---: | ---: | ---: |
| Chromium | 3.360 ms | 1.260 ms | −62.5% | 40/40 |
| Firefox | 9.275 ms | 1.600 ms | −82.7% | 40/40 |
| WebKit | 969.325 ms | 30.550 ms | −96.8% | 40/40 |

These measurements cover one synthetic pattern with 4,096 small records. Windows WebKit delivered many request events roughly a frame apart. Do not extrapolate that gain to Safari, a sparse workload, an entire app or an arbitrary IndexedDB wrapper. Only the optional read module merits further testing. The core and localForage engines already probe ranges and fall back on gaps. Do not transfer the revision protocol or early transaction completion into adapters whose callers own the transaction.

## First implementation on the performance branch

The [implementation run](keyval-implemented.json) and the original shared-probe experiment have identical esbuild SHA-256 digests. The repeat measured 62.0%, 85.0% and 96.8% less mean latency for 64 consecutive integers in Chromium, Firefox and WebKit respectively, with 40/40 wins in each engine. The [desktop checks](integer-ranges-desktop.json) ran against the built package, including the worker. Only the batch entry and worker fingerprints changed. Esbuild renamed local variables in the writer bundle. Its normalized source and 2,035 byte minified size were unchanged.

## Missing keys and sparse controls

[Boundary tests of the first implementation](keyval-edges.json) exposed a regression. With the last record missing, the extra key probe followed by individual requests increased mean latency by 31.8% in Chromium, 38.3% in Firefox and 6.3% in WebKit. This run used 16 keys in all four cases. To reproduce the first implementation, run the commands below at commit bb40a9d.

The [revised implementation](../../../packages/idb-keyval/src/batch.ts) accepts gaps in a range of safe integers. Every stored integer in the requested interval must be one of the requested keys. The reader verifies that there are no fractions, fetches the values, then fills the missing positions with undefined. The standalone import measured 802 bytes gzip, 112 bytes above 1.0.0. The default module, compact module and write behavior are unchanged. [Desktop compatibility](integer-gaps-desktop.json) covers the revised build.

[Revised raw samples](keyval-gaps.json) include the 1.0.0 and revised means, presented below with percentage change in mean latency and pair wins. The raw label `minRange` now uses 64 keys to repeat the original dense workload. Each other scenario uses 16. Firefox has many ties at the timer resolution. The laptop was also running other checks, so use the samples to identify promising work, not to predict production timings.

| Workload | Chromium | Firefox | Windows WebKit |
| --- | --- | --- | --- |
| 64 consecutive integers | 1.353 → 0.532 ms (-60.6%, 40/40) | 4.350 → 0.950 ms (-78.2%, 40/40) | 968.925 → 33.325 ms (-96.6%, 40/40) |
| 16 integers, last record absent | 0.435 → 0.278 ms (-36.2%, 35/40) | 1.125 → 0.575 ms (-48.9%, 20/40) | 242.200 → 30.350 ms (-87.5%, 40/40) |
| 16 integers, extra fraction in store | 0.425 → 0.560 ms (+31.8%, 5/40) | 1.050 → 1.275 ms (+21.4%, 5/40) | 242.250 → 257.075 ms (+6.1%, 0/40) |
| 16 integers, step of 101 | 0.410 → 0.405 ms (-1.2%, 15/40) | 1.000 → 1.175 ms (+17.5%, 4/40) | 243.600 → 243.425 ms (-0.1%, 18/40) |

A fractional record forces individual reads in the same transaction to prevent copying an unrelated value. The probe adds latency in this case. The spaced control bypasses the range read but still measured slower in Firefox. Keep this candidate on a development branch. Continue using the main getMany export when key distributions are unknown. No results here apply to physical phones.

## Reproduce

After installing the workspace and browsers, run each command separately. The first run may take over ten minutes on Windows WebKit.

```sh
node bench/db/keyval-transfer.mjs
node bench/db/keyval-transfer.mjs --dense
node bench/db/keyval-transfer.mjs --reuse --verify
node bench/db/keyval-transfer.mjs --reuse
node bench/db/keyval-transfer.mjs --edges
npm run test:phones
node bench/advanced/verify.mjs
```
