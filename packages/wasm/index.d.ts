export interface Codec {
  encode(bytes: Uint8Array): Uint8Array
  decode(frame: Uint8Array): Uint8Array
  encodeText(text: string): Uint8Array
  decodeText(frame: Uint8Array): string
  /** Capacity of the current Wasm linear memory in bytes. */
  memoryBytes(): number
}
export interface TransferOptions {
  /** Transfer full owned buffers to the worker, detaching them from the caller. */
  transfer?: boolean
}
export interface WorkerCodec {
  encode(bytes: Uint8Array, options?: TransferOptions): Promise<Uint8Array>
  decode(frame: Uint8Array, options?: TransferOptions): Promise<Uint8Array>
  encodeText(text: string): Promise<Uint8Array>
  decodeText(frame: Uint8Array, options?: TransferOptions): Promise<string>
  memoryBytes(): Promise<number>
  close(): void
}
export function createCodec(source?: BufferSource | WebAssembly.Module): Promise<Codec>
export function createWorkerCodec(worker?: Worker): WorkerCodec
