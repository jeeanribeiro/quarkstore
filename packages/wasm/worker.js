import { createCodec } from './index.js'
let ready
self.onmessage = async ({ data: { id, method, value } }) => {
  try {
    const codec = await (ready ??= createCodec().catch((error) => {
      ready = undefined
      throw error
    }))
    if (!Object.hasOwn(codec, method)) throw Error('Unknown operation')
    const result = codec[method](value)
    self.postMessage({ id, value: result }, result instanceof Uint8Array ? [result.buffer] : [])
  } catch (error) {
    self.postMessage({ id, error: error.message })
  }
}
