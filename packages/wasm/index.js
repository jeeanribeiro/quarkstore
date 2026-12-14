const MAX = 16 * 1024 * 1024
const HEADER = 12
function check(bytes, decode) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected a Uint8Array')
  if (bytes.byteLength > MAX + (decode ? HEADER : 0)) throw new RangeError('Input exceeds 16 MiB')
}

// No network, compilation or thread startup on import.
export async function createCodec(source) {
  if (source === undefined) {
    const response = await fetch(new URL('./dist/codec.wasm', import.meta.url))
    if (!response.ok) throw Error('Could not load QuarkStore codec')
    source = await response.arrayBuffer()
  }
  const result = await WebAssembly.instantiate(source)
  const wasm = (result.instance || result).exports
  const encoder = new TextEncoder()
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  function reserve(size) {
    const ptr = wasm.reserve(size)
    if (!ptr) throw new RangeError('Input too large')
    return new Uint8Array(wasm.memory.buffer, ptr, size)
  }
  function transform(decode, size) {
    const n = wasm.transform(decode, size)
    if (n < 0) throw new Error('Invalid QuarkStore frame')
    // Compression may grow linear memory. Never return a borrowed view to the caller.
    return new Uint8Array(wasm.memory.buffer, wasm.output(), n)
  }
  function read(bytes, decode) {
    check(bytes, decode)
    reserve(bytes.length).set(bytes)
    return transform(decode, bytes.length)
  }
  return {
    encode(bytes) {
      return read(bytes, 0).slice()
    },
    decode(frame) {
      return read(frame, 1).slice()
    },
    encodeText(text) {
      if (typeof text !== 'string') throw new TypeError('Expected a string')
      if (text.length > MAX) throw new RangeError('Input exceeds 16 MiB')
      // An exact-sized ASCII fast path avoids a second full JS allocation.
      const ascii = !/[^\x00-\x7f]/.test(text)
      if (!ascii && /[\ud800-\udfff]/u.test(text)) throw new TypeError('Invalid Unicode')
      const capacity = ascii ? text.length : Math.min(MAX, 3 * text.length)
      const { read, written } = encoder.encodeInto(text, reserve(capacity))
      if (read !== text.length) throw new RangeError('Input exceeds 16 MiB')
      return transform(0, written).slice()
    },
    decodeText(frame) {
      return decoder.decode(read(frame, 1))
    },
    memoryBytes() {
      return wasm.memory.buffer.byteLength
    },
  }
}

export function createWorkerCodec(
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }),
) {
  const pending = new Map()
  let closed = false,
    seq = 0
  function close() {
    if (closed) return
    closed = true
    worker.terminate()
    for (const request of pending.values()) request.reject(new Error('Codec worker closed'))
    pending.clear()
  }
  worker.onerror = worker.onmessageerror = close
  worker.onmessage = ({ data }) => {
    const entry = pending.get(data.id)
    if (!entry) return
    pending.delete(data.id)
    if (data.error) entry.reject(new Error(data.error))
    else entry.resolve(data.value)
  }
  function call(method, value, transfer = false) {
    return new Promise((resolve, reject) => {
      if (closed) throw Error('Codec worker closed')
      const bytes = method === 'encode' || method === 'decode' || method === 'decodeText'
      if (bytes) check(value, method !== 'encode')
      if (
        transfer &&
        (!bytes ||
          value.byteOffset ||
          value.byteLength !== value.buffer.byteLength ||
          !(value.buffer instanceof ArrayBuffer))
      )
        throw TypeError('Transfer requires an entire ArrayBuffer')
      const id = ++seq
      worker.postMessage({ id, method, value }, transfer ? [value.buffer] : [])
      pending.set(id, { resolve, reject })
    })
  }
  return {
    encode: (data, options) => call('encode', data, options?.transfer),
    decode: (data, options) => call('decode', data, options?.transfer),
    encodeText: (text) => call('encodeText', text),
    decodeText: (data, options) => call('decodeText', data, options?.transfer),
    memoryBytes: () => call('memoryBytes'),
    close,
  }
}
