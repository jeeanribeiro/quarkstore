# QuarkStore performance lab

This directory is independent from the npm exports. Its WebAssembly modules, intermediate representations, dependencies and fixtures stay out of the storage package. All experiments run in disposable local browser contexts.

## Replay

Use Node 22.12+, npm, a current Rust stable toolchain with Cargo, and LLVM with clang and llvm-ar on PATH. On Windows, Rust also needs its native host build tools to compile the dependencies' build scripts. The recorded build used rustc 1.100.1. The engine comparison loads the core from RC1 (`a7ce3f3`) and RC2 (`415aca3`) and verifies all six source files by SHA-256. Use a full clone or the verified baselines in the RC3 offline ZIP. For storage measurements alone, run `npm run lab:engine` after installing the JS dependencies and browsers. Rust is only required for the codec build.

```sh
npm ci
npx playwright install chromium firefox webkit
rustup target add wasm32-unknown-unknown
npm run lab
npm run test:pack
npm run docs:build
node scripts/serve.mjs
```

Open [the English lab](http://127.0.0.1:4173/lab.html) or [o laboratório em português](http://127.0.0.1:4173/pt/lab.html). The normal docs build reads the saved snapshots and does not need Rust. For a quick local check, build the JS package first and run the following commands.

```sh
npm run build
npm run lab:build
npm run lab:codecs -- --quick chromium
npm run lab:engine -- --quick chromium
npm run lab:fresh -- --quick
```

Quick runs write into ignored `lab/dist`. Full runs replace the corresponding tracked JSON snapshots in [results](results). The report script checks sample counts and stage timings and produces the downloadable CSVs and summary under `site/public/lab`. Run `npm run lab:report` to refresh them independently. Close other CPU-intensive applications before a full performance run.

## Experiments

- **lab:build** builds separate release modules using Cargo.lock, records sizes and SHA-256 values and tests the JS bridge. The module exports reserve, transform, output and memory. The caller copies bytes to the input buffer and gets a separate owned output array. Do not use this laboratory ABI with untrusted payloads. The 16 MiB buffer limit is for these fixtures and is unrelated to QuarkStore's storage capacity.
- **lab:codecs** benchmarks stored objects and typed arrays alongside JSON UTF-8, browser gzip, LZ4 blocks via lz4_flex, Zstandard level 1 via Rust zstd-safe and the reference C library, and MessagePack via Rust rmp-serde and serde_json. The last prototype includes conversion to and from JSON, so its timing measures this complete bridge. JS JSON-compatible test objects contain deterministic catalog rows. The binary fixture is a seeded high-entropy byte stream. These encodings do not preserve every structured-clone type.
- **lab:engine** runs RC1, RC2 and the current source in the same page with the same store. It rotates order and checks every returned value outside the timers. getMany uses a single dense list. getAuto and setAuto issue individual calls in atomic mode. getSparse selects even sequence IDs. getOpaque selects even IDs ending in `-item`. Both families are interleaved, so each test selects a quarter of those records. The first probe on unfamiliar keys is part of warm-up. The unit tests also count requests on the first call and when the hint expires.
- Write trials clear the store before each timed run. The two Repeated scenarios cycle through a tenth as many keys as writes. They store 512-character strings, allowing primitive coalescing. Unique writes use the same size. setIndependent uses individual transactions and also measures stock localForage 1.10.0. Each trial checks the entire committed store using RC1 against an independent Map. The tests include two warm-ups and nine samples for Chromium and Firefox, one warm-up and three samples for WebKit on Windows. Absolute times depend on the environment and the run order. The original two-version trials used a different dataset and reset strategy and are archived under `results/rc2`.
- **lab:probes** isolates the extra key scan on a sorted, fully populated fixture in Chromium and Firefox. Stride 1 selects adjacent keys. Stride 2 skips every other key. It compares direct gets, a bounded probe, a preliminary sample of eight keys and a preliminary count. Unlike the full library comparison, this microbenchmark assumes all requested keys are present and ordered. It only informs the choice of query strategy.

## Reading the numbers

Run `npm run lab:fresh` to isolate database history on Chromium and Firefox. Each version gets its own new browser context on every round, alternating order for two warm-ups and 15 measured pairs. Each run writes 1,000 unique even keys with setMany, then 1,000 odd keys ending in a text suffix with atomic set calls. It reads the even keys once and the odd ones twice, checks every result, runs two batches of 1,000 writes to 100 keys each, then writes 1,000 independent keys. The payloads are 512-character strings. The final store must match a reference Map. Browser startup and opening are outside the timers. Fresh and reused fixtures differ, so compare versions within each fixture. Rebuild both engine snapshots and fresh snapshots before refreshing the report after a core change.

Use `node lab/compare.mjs --fresh --independent chromium` to measure just 1,000 independent writes to an empty store in isolated contexts. This control removes all preceding batches. Its samples go to `results/independent-chromium.json`.

Wall times are in milliseconds. Codec latency starts before serialization and ends after deserialization. It includes adapter copies, commit and read. Verification, fixture generation and cleanup are outside the timer. Payload length for a native JSON object is unknown. For encoded variants it is the exact byte length passed to IndexedDB, including the four-byte size header on Wasm records. This is distinct from on-disk usage.

Each codec scenario instantiates fresh modules for that size and kind and reuses them during one warm-up and five measured rounds. The script records the maximum sampled JS heap increase in each round where supported, and the capacity of each module's linear memory. Heap samples can miss short-lived allocations or garbage collection. These measures are not additive. The single startup sample separates local routing, compilation, instantiation and first use. Browser cache and timer resolution affect those numbers.

The published runs are exploratory desktop results. The 95th percentile of five rounds is the maximum. Recheck on physical mobile devices before a release decision. No automatic data conversion is enabled.
