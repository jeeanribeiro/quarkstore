# Performance lab

The RC2 core uses native IndexedDB. Compare it against RC1 first, then inspect what happens when a record goes through compression or a different serialization format. The experiments use synthetic data. No WebAssembly is included in the npm package.

<Experiments/>

<a href="/lab/engine.csv" download>Storage timings · CSV ↘</a> · <a href="/lab/codecs.csv" download>Codecs and memory · CSV ↘</a>

## Storage behavior

Use `getMany(keys)` for a list or `batching: "atomic"` for adjacent calls. For 32 or more distinct keys, QuarkStore checks up to N + 1 keys in the requested range. If the range contains only requested keys, one bulk read returns the values. Results are put back into input order, with undefined for absent keys. Duplicate keys still get separate object clones.

For sparse selections the library reads each requested key individually after the probe. This avoids copying unrelated values but costs an extra request. In the sparse test, every second record is requested. Single writes stay independent. When available, explicit commit starts as soon as all synchronous writes are submitted. Promises still wait for the completion event.

Read and write tests rotate implementations against the same database. getAuto and setAuto group concurrent calls. setIndependent uses a separate transaction per key. Values in the dense range have 512 ASCII characters. The Chromium and Firefox runs use 1,000 records, two warm-ups and nine measured rounds. WebKit on Windows uses 100 records, one warm-up and three rounds. This result does not predict Safari performance.

## What the codec test includes

The measured interval starts with an object or byte array. It includes serialization, conversion and copies across the Wasm boundary, optional compression, writing one record to commit, reading it back and reconstructing the result. All results are checked outside the timer. The page reports five measured rounds after one warm-up. Each stage has its own median. The median of total time can differ from their sum. With five samples p95 is the maximum observed.

The catalog uses reproducible product data. The binary case uses high-entropy pseudorandom bytes. Sizes range from 1,000 to 10,000,000 bytes. Native objects keep structured clone semantics. JSON-based methods only support the test data model. The MessagePack prototype converts through JSON on both sides. Each Rust module is compiled separately. Zstd uses level 1 and the browser provides gzip.

## Memory and startup

Encoded sizes are logical byte lengths, including a four-byte size header for the Wasm formats. The browser does not expose the physical size of a single structured object. Wasm reports linear memory capacity after processing. The JS column is the median of the largest observed increase over each trial’s starting heap, sampled after each stage on Chromium. Garbage collection can obscure allocations. This is not peak process memory. A dash means unavailable or not applicable.

Startup is one observation per module in a fresh browser context. It separates compilation, instantiation and the first small round trip. Local fixture delivery is recorded separately in the JSON and excluded from these timings. Timer resolution can produce zeroes. Repeat on target devices under representative load before adopting a codec.
