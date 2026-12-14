// Browser compression control, with the same ownership rules as the Wasm worker.
self.onmessage = async ({ data: { id, method, value } }) => {
  try {
    const stream = method === 'encode' ? new CompressionStream('gzip') : new DecompressionStream('gzip')
    const result = new Uint8Array(
      await new Response(new Blob([value]).stream().pipeThrough(stream)).arrayBuffer(),
    )
    self.postMessage({ id, value: result }, [result.buffer])
  } catch (error) {
    self.postMessage({ id, error: error.message })
  }
}
