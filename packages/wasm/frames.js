// The container stores complete QS1 frames, so the Rust ABI and old inputs remain usable.
const MAGIC = 0x51534601
function join(parts) {
  const bytes = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0))
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  return bytes
}
export function createFramedCodec(
  codec,
  { blockSize = 1024 * 1024, maxOutput = 64 * 1024 * 1024 } = {},
) {
  if (
    !Number.isSafeInteger(blockSize) ||
    blockSize < 1 ||
    blockSize > 16777216 ||
    !Number.isSafeInteger(maxOutput) ||
    maxOutput < 1
  )
    throw RangeError('Invalid frame limits')
  async function* compress(input) {
    let total = 0,
      sequence = 0
    for await (const source of input) {
      if (!(source instanceof Uint8Array)) throw TypeError('Expected bytes')
      total += source.length
      if (total > maxOutput) throw RangeError('Input exceeds frame budget')
      for (let i = 0; i < source.length; i += blockSize) {
        const frame = await codec.encode(source.subarray(i, i + blockSize))
        const header = new Uint8Array(12),
          view = new DataView(header.buffer)
        view.setUint32(0, MAGIC)
        view.setUint32(4, sequence++)
        view.setUint32(8, frame.length)
        yield join([header, frame])
      }
    }
    const end = new Uint8Array(12),
      view = new DataView(end.buffer)
    view.setUint32(0, MAGIC)
    view.setUint32(4, sequence)
    yield end
  }
  async function* decompress(input) {
    let size = 0,
      sequence = 0,
      done = false
    for await (const block of input) {
      const view = new DataView(block.buffer, block.byteOffset, block.length)
      if (
        done ||
        block.length < 12 ||
        view.getUint32(0) !== MAGIC ||
        view.getUint32(4) !== sequence++ ||
        view.getUint32(8) !== block.length - 12
      )
        throw Error('Invalid QSF1 block')
      if (block.length === 12) {
        done = true
        continue
      }
      if (block.length < 24 || (size += view.getUint32(16, true)) > maxOutput)
        throw RangeError('Invalid decompression size')
      yield await codec.decode(block.subarray(12))
    }
    if (!done) throw Error('Truncated QSF1 stream')
  }
  async function collect(stream) {
    const parts = []
    for await (const part of stream) parts.push(part)
    return join(parts)
  }
  return {
    compress,
    decompress,
    encode: (bytes) => collect(compress([bytes])),
    async decode(bytes) {
      if (bytes[0] === 81 && bytes[1] === 83 && bytes[2] === 1) {
        if (new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint32(4, true) > maxOutput)
          throw RangeError('Invalid decompression size')
        return codec.decode(bytes)
      }
      function* blocks() {
        let i = 0
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
        while (i < bytes.length) {
          const n = 12 + view.getUint32(i + 8)
          yield bytes.subarray(i, i + n)
          i += n
        }
      }
      return collect(decompress(blocks()))
    },
  }
}
