<script setup>
import { withBase } from 'vitepress'
</script>

# Performance lab

Compare three releases of the storage engine on identical synthetic data. The second section shows the compression and serialization experiments from RC2. The five storage packages have no WebAssembly dependency. The [optional codec](#optional-wasm-codec) has its own archive.

<Experiments/>

<a :href="withBase('/lab/engine.csv')" download>Reused database · CSV ↘</a> · <a :href="withBase('/lab/fresh.csv')" download>Fresh database · CSV ↘</a> · <a :href="withBase('/lab/codecs.csv')" download>Codecs and memory · CSV ↘</a>

## Storage behavior

Use `getMany(keys)` for a list or `batching: "atomic"` for adjacent calls. For 32 or more distinct keys, QuarkStore can check up to N + 1 keys in the requested range. If the range contains only requested keys, one bulk read returns the values. Results are put back into input order, with undefined for absent keys. Duplicate keys still get separate object clones.

RC4 goes straight to individual reads when the endpoints suggest widely spaced sequence IDs, including IDs with a shared suffix like .json. For other keys, a handle can remember one short key that fell between the requested keys. If that key is still excluded, the query can skip the probe up to 31 times. Only a fresh check inside the current transaction can authorize a bulk read. A wrong prediction can cost time. Values always come from the database.

Read and write tests rotate implementations against the same database. getSparse and getOpaque select even IDs from two interleaved series, one numeric and one with a text suffix. The first call on an unfamiliar range can incur a probe during warm-up.

getAuto and setAuto group concurrent calls. setIndependent uses a separate transaction per key. In repeated batches each key gets ten 512-character strings. QuarkStore can skip overwritten small strings and other primitive values within one transaction on stores with out-of-line keys and no indexes. Promises still wait for transaction completion.

With a reused database, Chromium and Firefox use 1,000 operations, two warm-ups and nine measured rounds. WebKit on Windows uses 100 operations, one warm-up and three rounds. This result does not predict Safari performance.

In **New per run** mode each version starts in its own isolated browser context. RC3 and RC4 alternate order across 15 measured rounds after two warm-ups. Reads select 1,000 out of 2,000 strings of 512 characters. getOpaqueFirst measures the first call on keys with a text suffix. getOpaqueWarm repeats the same query. Compare versions within one mode because the fixtures and database history differ between tests.

## What the codec test includes

The measured interval starts with an object or byte array. It includes serialization, conversion and copies across the Wasm boundary, optional compression, writing one record to commit, reading it back and reconstructing the result. All results are checked outside the timer. The page reports five measured rounds after one warm-up. Each stage has its own median. The median of total time can differ from their sum. With five samples p95 is the maximum observed.

The catalog uses reproducible product data. The binary case uses high-entropy pseudorandom bytes. Sizes range from 1,000 to 10,000,000 bytes. Native objects keep structured clone semantics. JSON-based methods only support the test data model. The MessagePack prototype converts through JSON on both sides. Each Rust module is compiled separately. Zstd uses level 1 and the browser provides gzip.

## Memory and startup

Encoded sizes are logical byte lengths, including a four-byte size header for the Wasm formats. The browser does not expose the physical size of a single structured object. Wasm reports linear memory capacity after processing. The JS column is the median of the largest observed increase over each trial’s starting heap, sampled after each stage on Chromium. Garbage collection can obscure allocations. This is not peak process memory. A dash means unavailable or not applicable.

Startup is one observation per module in a fresh browser context. It separates compilation, instantiation and the first small round trip. Local fixture delivery is recorded separately in the JSON and excluded from these timings. Timer resolution can produce zeroes. Repeat on target devices under representative load before adopting a codec.

## Optional Wasm codec

`@quarkstore/wasm` is an experimental Rust and LZ4 module for export files and separate caches. It accepts byte arrays and UTF-8 text up to 16 MiB. Reuse one instance across calls to avoid repeated initialization. A worker can transfer buffers off the main thread when the caller no longer needs them.

```js
import { createCodec } from '@quarkstore/wasm'

const codec = await createCodec()
const frame = codec.encodeText(JSON.stringify(settings))
const restored = JSON.parse(codec.decodeText(frame))
```

The binary adds 11,652 bytes at gzip level 9 before the JS loader. It checks a 12-byte header and checksum on decode. Small or poorly compressible inputs can stay raw inside the frame. Keep this format separate from live application records. Replacing an indexed object with bytes would change the values visible to existing readers.

Use `npm run wasm:verify` to build and test the archive with the Rust `wasm32-unknown-unknown` target installed. Then run `npm run bench:wasm` for full IndexedDB round trips on all three desktop engines. The comparisons above remain snapshots of the earlier RC2 lab.
