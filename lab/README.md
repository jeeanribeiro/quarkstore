# QuarkStore performance lab

This directory is independent from the npm exports. Its WebAssembly modules, intermediate representations, dependencies and fixtures stay out of the storage package. All experiments run in disposable local browser contexts.

## Replay

Use Node 22.12+, npm, a current Rust stable toolchain with Cargo, and LLVM with clang and llvm-ar on PATH. On Windows, Rust also needs its native host build tools to compile the dependencies' build scripts. The recorded build used rustc 1.100.1. The engine comparison loads three RC1 source files from Git commit `a7ce3f380b87a7fe72dae780362e7edb290c8259`. Use a full clone, or use the verified baseline already included in the offline ZIP.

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
```

Quick runs write into ignored `lab/dist`. Full runs replace the corresponding tracked JSON snapshots in [results](results). The report script checks sample counts and stage timings and produces the downloadable CSVs and summary under `site/public/lab`. Run `npm run lab:report` to refresh them independently. Close other CPU-intensive applications before a full performance run.

## Experiments

- **lab:build** builds separate release modules using Cargo.lock, records sizes and SHA-256 values and tests the JS bridge. The module exports reserve, transform, output and memory. The caller copies bytes to the input buffer and gets a separate owned output array. Do not use this laboratory ABI with untrusted payloads. The 16 MiB buffer limit is for these fixtures and is unrelated to QuarkStore's storage capacity.
- **lab:codecs** benchmarks stored objects and typed arrays alongside JSON UTF-8, browser gzip, LZ4 blocks via lz4_flex, Zstandard level 1 via Rust zstd-safe and the reference C library, and MessagePack via Rust rmp-serde and serde_json. The last prototype includes conversion to and from JSON, so its timing measures this complete bridge. JS JSON-compatible test objects contain deterministic catalog rows. The binary fixture is a seeded high-entropy byte stream. These encodings do not preserve every structured-clone type.
- **lab:engine** runs the RC1 source and the current source in the same page with the same store. It rotates order and checks every returned value outside the timers. getMany uses a single dense list. getAuto and setAuto issue individual calls in atomic mode. getSparse requests every second key. setIndependent uses individual transactions and also measures stock localForage 1.10.0. The tests include two warm-ups and nine samples for Chromium and Firefox, one warm-up and three samples for WebKit on Windows.
- **lab:probes** isolates the extra key scan on a sorted, fully populated fixture in Chromium and Firefox. Stride 1 selects adjacent keys. Stride 2 skips every other key. It compares direct gets, a bounded probe, a preliminary sample of eight keys and a preliminary count. Unlike the full library comparison, this microbenchmark assumes all requested keys are present and ordered. It only informs the choice of query strategy.

## Reading the numbers

Wall times are in milliseconds. Latency starts before serialization and ends after deserialization. It includes adapter copies, commit and read. Verification, fixture generation and cleanup are outside the timer. Payload length for a native JSON object is unknown. For encoded variants it is the exact byte length passed to IndexedDB, including the four-byte size header on Wasm records. This is distinct from on-disk usage.

Each codec scenario instantiates fresh modules for that size and kind and reuses them during one warm-up and five measured rounds. The script records the maximum sampled JS heap increase in each round where supported, and the capacity of each module's linear memory. Heap samples can miss short-lived allocations or garbage collection. These measures are not additive. The single startup sample separates local routing, compilation, instantiation and first use. Browser cache and timer resolution affect those numbers.

The published runs are exploratory desktop results. The 95th percentile of five rounds is the maximum. Recheck on physical mobile devices before a release decision. No automatic data conversion is enabled.
