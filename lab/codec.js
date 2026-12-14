const codes = { lz4: 0, zstd: 2, msgpack: 4 }
/** Each module owns its scratch buffers. Copy the result before reusing them. */
export function codec(name, instance) {
  const op = codes[name]
  if (typeof op !== 'number') throw new TypeError('Unknown algorithm')
  const wasm = instance.exports
  function apply(code, bytes, raw = 0) {
    if (!(bytes instanceof Uint8Array) || !Number.isSafeInteger(raw) || raw < 0 || raw > 16777216)
      throw new RangeError('Invalid input')
    const ptr = wasm.reserve(bytes.length)
    if (!ptr) throw new RangeError('Input exceeds 16 MiB')
    new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes)
    const n = wasm.transform(code, raw)
    if (n < 0) throw Error('Codec failed or unexpected output length')
    return new Uint8Array(wasm.memory.buffer, wasm.output(), n).slice()
  }
  return {
    encode: (bytes) => apply(op, bytes),
    decode: (bytes, raw) => apply(op + 1, bytes, raw),
    memory: () => wasm.memory.buffer.byteLength,
  }
}
