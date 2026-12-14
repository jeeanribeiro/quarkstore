# QuarkStore 1.0.0-rc.3

Verified on December 14, 2026, on Windows x64. [Local lab](http://127.0.0.1:4173/lab.html) · [Reproduction steps](lab/README.md) · [RC2 and Rust/Wasm](VERIFICATION-RC2.md) · [RC1](VERIFICATION-RC1.md)

## Changes

- The API, data format and default browser durability are unchanged. Each independent `set` opens its own transaction. Its promise waits for commit.
- For at least 32 keys, a read can skip the extra key probe when endpoints suggest spaced fixed-width numeric IDs. In other ranges the instance can remember one unrelated key of up to 128 characters found by the probe. Up to 31 later queries that exclude that key may go straight to individual reads. Before a bulk value read, the library always verifies the range in the current transaction. Another tab can change the cost of the strategy. All values come from the database.
- In `setMany` and atomic sequences consisting entirely of `set` operations, later writes to a key may replace earlier writes of numbers, booleans, null, undefined and strings up to 65,536 UTF-16 code units. This requires out-of-line keys and no secondary indexes. IndexedDB still clones objects and potentially invalid values. Observers receive the original keys after commit.
- `deleteMany` removes duplicate keys. `update` and compatibility Blob writes can request commit as soon as they submit the final operation.
- In tests, a batch of 1,000 updates to 100 keys with simple values required 100 IndexedDB `put` calls. The browser determines physical disk writes.

## Fresh database per round

Median milliseconds over 15 rounds after two warmups, RC2 → RC3. Each version opened a separate context each round. Execution order alternated. Each measurement used 1,000 operations with 512-character strings. Reads selected half of 2,000 records. Repeated writes updated each of 100 keys ten times.

| Operation | Chromium | Firefox |
| --- | ---: | ---: |
| Sparse reads, numeric IDs | 36.5 → 35.5 | 72 → 70 |
| Text suffix, first request | 36.5 → 36.1 | 72 → 74 |
| Text suffix, repeated request | 34.9 → 33.9 | 73 → 74 |
| setMany, unique keys | 53 → 54.3 | 78 → 78 |
| Grouped set, unique keys | 64.2 → 68.3 | 84 → 84 |
| setMany, repeated keys | 89.2 → 7.2 | 85 → 10 |
| Grouped set, repeated keys | 111.3 → 8.5 | 94 → 16 |
| Independent set at end of sequence | 183.4 → 199 | 238 → 239 |

Independent writes varied with database history. In the [isolated Chromium control](lab/results/rc3/independent-chromium.json), 1,000 independent writes to an empty database took 188.9 ms in RC2 and 185.5 ms in RC3. The median paired ratio was 1.002×. The results do not establish a general speedup for independent writes. Repeated updates within one atomic batch showed the largest gains.

Raw results for [Chromium](lab/results/rc3/fresh-chromium.json) and [Firefox](lab/results/rc3/fresh-firefox.json).

## Reused database

Median milliseconds, RC1 → RC2 → RC3. Chromium and Firefox ran nine rounds of 1,000 operations. WebKit for Windows ran three rounds of 100. This suite used a shared machine, a different distribution of keys and sizes and alternating versions on the same database.

| Operation | Chromium | Firefox | WebKit Windows |
| --- | ---: | ---: | ---: |
| getMany, dense range | 24.6 → 8.9 → 9 | 89 → 13 → 13 | 1,515 → 17 → 16 |
| getMany, interleaved numeric IDs | 19.9 → 22.1 → 19.8 | 86 → 90 → 88 | 1,518 → 1,516 → 1,516 |
| getMany, text suffix | 19.4 → 21.8 → 19.5 | 87 → 92 → 92 | 1,517 → 1,516 → 1,521 |
| setMany, unique keys | 337 → 289.9 → 370.9 | 90 → 92 → 93 | 1,521 → 1,517 → 1,518 |
| Grouped set, unique keys | 803 → 781.7 → 812 | 101 → 92 → 96 | 1,517 → 1,519 → 1,519 |
| setMany, repeated keys | 1,681 → 1,648.6 → 257.9 | 101 → 96 → 11 | 1,521 → 1,513 → 151 |
| Grouped set, repeated keys | 1,007.8 → 1,118 → 53 | 98 → 102 → 18 | 1,517 → 1,516 → 151 |
| Independent set | 2,253.3 → 2,241.9 → 2,117.8 | 590 → 310 → 311 | 1,573 → 47 → 49 |

RC3 skipped the extra probe for the tested numeric case and recovered RC1 performance on Chromium. Firefox stayed 2 ms above RC1. Arbitrary keys may still incur the first range check. With a reused database, Chromium `setMany` times for unique keys increased over the rounds for all versions. RC3's median was 28% above RC2 on the reused database and 2.5% higher on a fresh database. Unique writes remain a limitation.

Raw results for [Chromium](lab/results/rc3/engine-chromium.json), [Firefox](lab/results/rc3/engine-firefox.json) and [WebKit](lab/results/rc3/engine-webkit.json).

## Verification and delivery

- 28 logic tests and 33 browser tests. Line coverage was 99.01% and branch coverage was 96.63%.
- Gzipped core size was 2,684 bytes, up 444 bytes from RC2. Core plus compatibility measured 3,948 bytes. Zero runtime dependencies. An isolated consumer verified ESM, CommonJS and TypeScript.
- Run `node scripts/serve.mjs` from the extracted ZIP to open the compiled site. Copy the archive into your app directory and run `npm install ./quarkstore-idb-1.0.0-rc.3.tgz`.
- Local archive SHA-256 `be163dd4efda0ff66115c1378053f01674e6c313a5057ee016f61a0cbedecbde`.
- RC3 was never published to npm. Safari and physical mobile testing were pending at RC3. The small Windows WebKit sample cannot predict Safari performance.
