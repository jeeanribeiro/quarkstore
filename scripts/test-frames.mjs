import { createFramedCodec } from '@quarkstore/wasm/frames'
import { createCodec } from '@quarkstore/wasm'
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const codec = await createCodec(readFileSync('packages/wasm/dist/codec.wasm'))
const frame = createFramedCodec(codec)
const source = new Uint8Array(17 * 1024 ** 2).fill(42)
const packed = await frame.encode(source)
assert.deepEqual(await frame.decode(packed), source)
assert.deepEqual(await frame.decode(codec.encode(source.subarray(0, 10))), source.subarray(0, 10))
await assert.rejects(frame.decode(packed.slice(0, -12)))
await assert.rejects(createFramedCodec(codec, { maxOutput: 100 }).decode(packed))
packed[21] ^= 1
await assert.rejects(frame.decode(packed))
console.log('Frame checks passed')
