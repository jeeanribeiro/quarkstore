# @quarkstore/wasm

An experimental, opt-in Rust/LZ4 codec for byte arrays and UTF-8 text. It has no runtime npm dependencies. The five storage packages do not import this module.

Use a separate export file or a dedicated cache store. Encoding changes the value type and can break indexes and reads by other libraries. Keep a copy of the original data. Do not use this preview as your only backup.

## Browser

Install the local archive with `npm install ./quarkstore-wasm-0.1.0-alpha.2.tgz`. Serve `index.js`, `worker.js` and `dist/codec.wasm` with their relative layout intact or configure your bundler to emit the worker and Wasm assets. Serve the binary with `application/wasm`. A module worker requires an origin that permits it.

```js
import { createCodec, createWorkerCodec } from '@quarkstore/wasm'

const codec = await createCodec()
const frame = codec.encodeText(JSON.stringify({ theme: 'dark' }))
const settings = JSON.parse(codec.decodeText(frame))

const worker = createWorkerCodec()
try {
  const bytes = new Uint8Array(100000)
  const packed = await worker.encode(bytes)
  const restored = await worker.decode(packed, { transfer: true })
  console.log(restored.byteLength)
} finally {
  worker.close()
}
```

`createCodec(source)` accepts Wasm bytes or a compiled `WebAssembly.Module`. In a browser it fetches the adjacent binary by default. In Node, pass `readFileSync(fileURLToPath(import.meta.resolve('@quarkstore/wasm/codec.wasm')))` from `node:fs` and `node:url`. Keep a codec alive across operations. Each instance owns reusable scratch space. `memoryBytes()` reports linear memory capacity, excluding JavaScript and process overhead.

`encode` and `decode` return fresh byte arrays. `encodeText` rejects isolated surrogates. `decodeText` requires valid UTF-8. The worker methods return promises. An optional `{ transfer: true }` transfers the caller's entire input ArrayBuffer and detaches it, even if decoding later fails. Only use it for a full, disposable buffer. Subarrays require the default copy mode. `close()` terminates the worker and rejects pending operations.

## Experimental format

The maximum unencoded input size is 16 MiB. A 12-byte header stores the two ASCII bytes QS, version 1, encoding 0 (raw) or 1 (LZ4 block), uncompressed length and Adler-32 over the original bytes. Both integers are unsigned, little-endian and four bytes wide. Payloads under 512 bytes stay raw. At 64 KiB and above a three-window probe can skip unproductive compression. The encoder only keeps a compressed block when it saves space. A raw frame still adds its header. The decoder bounds output size and rejects invalid headers, lengths and checksums. The checksum detects accidental damage. Use trusted input and separate authentication for data from another source.

Measure the complete workload before enabling this package. Compression costs CPU, moves bytes between memories and can increase latency. The main storage API continues to use IndexedDB structured cloning.

Default loads share the compiled module, with isolated memory per codec. With the WebAssembly MIME type, the browser can compile while downloading. Use `npm run wasm:build -- --variants` for scalar, SIMD and Binaryen comparisons. Only the portable scalar artifact ships.
