# QuarkStore 1.0.0-rc.2

Verified on December 13, 2026, on Windows x64. [Local lab](http://127.0.0.1:4173/lab.html) · [Reproduction steps](lab/README.md) · [RC1](VERIFICATION-RC1.md)

## Decision

RC2 keeps the API and native data format. It reads dense ranges in bulk and starts committing synchronous writes as early as possible. Independent writes keep separate transactions. Atomic grouping remains optional. Experimental Wasm modules live in `lab` outside the npm package.

### Tests and package size

- All 22 Vitest and fake-indexeddb tests and 30 Playwright tests passed. Line coverage was 98.92% and branch coverage was 96.51%.
- An isolated consumer verified ESM, CommonJS and TypeScript. The site build passed checks for all 30 combinations of data, size and engine.
- The minified core measured 2,240 bytes with gzip, up 373 bytes from RC1. Core plus compatibility measured 3,498 bytes. Zero runtime dependencies.
- Rust/Wasm checks covered reused buffers, truncated inputs, incorrect lengths, Unicode and large payloads. The experimental formats have no persistence guarantees.

## Core performance

Median milliseconds per round, RC1 → RC2. We alternated implementations on the same database and verified the retrieved values. RC1 came from commit `a7ce3f3`. The machine was shared, so avoid combining absolute timings from separate runs.

| Operation | Chromium · 1,000 | Firefox · 1,000 | WebKit Windows · 100 |
| --- | ---: | ---: | ---: |
| getMany, dense range | 26.1 → 10.6 | 101 → 14 | 1,520 → 15 |
| Grouped get | 24.2 → 9.5 | 105 → 29 | 1,519 → 16 |
| getMany, interleaved keys | 23.4 → 26.8 | 76 → 77 | 1,518 → 1,521 |
| setMany | 207 → 213.2 | 82 → 84 | 1,522 → 1,520 |
| Grouped set | 462.4 → 429.5 | 94 → 94 | 1,501 → 1,502 |
| Independent set | 1,289.2 → 1,195.6 | 328 → 204 | 1,529 → 63 |
| Independent localForage | 1,249.4 | 401 | 1,527 |

Chromium and Firefox ran two warmups and nine measured rounds. WebKit on Windows ran one warmup and three measured rounds. The unusually high RC1 times on that platform warrant another run in Safari.

At 32 or more distinct keys RC2 checks up to N + 1 keys before reading values in bulk. An unrelated key in the range adds that check to the cost of individual reads and explains the sparse regression. We evaluated a preliminary count and an eight-key sample. In an isolated Chromium run, counting reduced the sparse median from 26.7 to 24.4 ms and raised the dense median from 8.5 to 9.4 ms. It also slowed sparse reads in Firefox. The bounded strategy avoids fetching unrelated values or counting the entire range.

Raw core results for [Chromium](lab/results/rc2/engine-chromium.json), [Firefox](lab/results/rc2/engine-firefox.json) and [WebKit](lab/results/rc2/engine-webkit.json). Selection experiments for [Chromium](lab/results/probes-chromium.json) and [Firefox](lab/results/probes-firefox.json).

## Rust and WebAssembly

We verified content across 750 measured cycles with synthetic JSON catalogs and pseudorandom bytes at 1 kB, 10 kB, 100 kB, 1 MB and 10 MB in decimal units. Each format had one warmup and each combination had five measurements. Timings include initial conversion, copying, compression where applicable, writing through commit, reading and reconstruction. Startup was measured separately.

### 10 MB catalog

| Method | Array bytes on Chromium | Chromium (ms) | Firefox (ms) | WebKit (ms) |
| --- | ---: | ---: | ---: | ---: |
| Native object | Physical size unknown | 80.6 | 292 | 145 |
| UTF-8 JSON | 10,000,000 | 128.7 | 202 | 98 |
| LZ4 | 2,407,521 | 132.9 | 279 | 112 |
| Zstandard level 1 | 1,430,336 | 137.6 | 420 | 154 |
| MessagePack via JSON | 8,377,215 | 287.2 | 1,286 | 346 |
| Browser gzip | 1,194,543 | 263.8 | 285 | 178 |

LZ4 reduced the byte array by 75.9% and Zstandard by 85.7% relative to UTF-8 JSON. The native object had the lowest total time on Chromium. UTF-8 JSON won on Firefox and WebKit. All compression methods increased size and total time for the 10 MB binary on all three engines. Automatic compression would penalize applications storing images and other compressed files.

### Startup and memory

| Module | Gzip | Linear memory after the 10 MB catalog |
| --- | ---: | ---: |
| LZ4 | 10,353 B | 22.15 MB |
| Zstandard | 134,514 B | 21.82 MB |
| MessagePack | 65,763 B | 112.20 MB |

The shared JS adapter adds 415 gzipped bytes. The MessagePack prototype converts via JSON at both ends, and timings include those conversions. Wasm memory represents linear capacity. Chromium JS heap samples vary with garbage collection. Do not sum the metrics or use them to estimate peak process memory. Startup figures reflect one observation per module and engine and exclude real network download time.

Full startup, phase, size and memory samples for [Chromium](lab/results/codecs-chromium.json), [Firefox](lab/results/codecs-firefox.json) and [WebKit](lab/results/codecs-webkit.json).

## Local use

The ZIP includes the site. Run `node scripts/serve.mjs` from the extracted directory. Copy the archive to your app directory and run `npm install ./quarkstore-idb-1.0.0-rc.2.tgz`. For a clone, follow the [README](README.md).

Package SHA-256

`d1b4b521995d425f3af5fd9446e7c49b7c0decf4ac8a813bc624d9d261d5f3b4`

RC2 was never published to npm. Physical Safari, Android and iOS testing, real quota pressure and idle-machine performance were pending at RC2.
