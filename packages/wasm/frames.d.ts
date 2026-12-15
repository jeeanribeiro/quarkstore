import type { Codec, WorkerCodec } from './index.js'
type Blocks = Iterable<Uint8Array> | AsyncIterable<Uint8Array>
export function createFramedCodec(
  codec: Codec | WorkerCodec,
  options?: { blockSize?: number; maxOutput?: number },
): {
  compress(input: Blocks): AsyncGenerator<Uint8Array>
  decompress(input: Blocks): AsyncGenerator<Uint8Array>
  encode(bytes: Uint8Array): Promise<Uint8Array>
  decode(bytes: Uint8Array): Promise<Uint8Array>
}
