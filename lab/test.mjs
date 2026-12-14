import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { codec } from './codec.js'
const text = new TextEncoder()
for (const name of ['lz4', 'zstd', 'msgpack']) {
  const { instance } = await WebAssembly.instantiate(readFileSync('lab/dist/' + name + '.wasm'))
  const api = codec(name, instance)
  assert.throws(() => api.encode(new Uint8Array(16777217)), RangeError)
  const inputs = [
    '{}',
    '[]',
    'null',
    'false',
    '{"k":"é水🦀","n":55,"x":[0,1,true,null]}',
    JSON.stringify({ k: 'xyz'.repeat(3500000) }),
  ]
  if (name !== 'msgpack')
    inputs.push(
      new Uint8Array(0),
      Uint8Array.from({ length: 200000 }, (_, i) => i & 255),
    )
  else assert.throws(() => api.encode(text.encode('{')))
  const encoded = inputs.map((input) => {
    const raw = typeof input === 'string' ? text.encode(input) : input
    return { raw, packed: api.encode(raw) }
  })
  for (const { raw, packed } of encoded.reverse()) {
    assert.deepEqual(api.decode(packed, raw.length), raw)
    assert.throws(() => api.decode(packed, raw.length + 1))
    if (packed.length > 4)
      assert.throws(() => api.decode(packed.slice(0, Math.floor(packed.length / 2)), raw.length))
  }
  console.log('OK', name, 'bounds, malformed frames, Unicode and buffer reuse')
}
