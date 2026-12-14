// localForage 1.10 persists a four-character binary tag after this marker.
const marker = '__lfsc__:'
const kinds: Record<string, any> = {
  si08: Int8Array,
  ui08: Uint8Array,
  uic8: Uint8ClampedArray,
  si16: Int16Array,
  ur16: Uint16Array,
  si32: Int32Array,
  ui32: Uint32Array,
  fl32: Float32Array,
  fl64: Float64Array,
}

export function bufferToString(data: ArrayBuffer) {
  const bytes = new Uint8Array(data)
  let binary = ''
  for (let start = 0; start < bytes.length; start += 8192)
    binary += String.fromCharCode(...bytes.subarray(start, start + 8192))
  return btoa(binary)
}

export function stringToBuffer(encoded: string) {
  return Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)).buffer
}

type Encoded = (text: string | null, error?: unknown) => void
export function serialize(value: any, done: Encoded) {
  const type = Object.prototype.toString.call(value).slice(8, -1)
  if (type === 'Blob' || type === 'File') {
    value.arrayBuffer().then(
      (data: ArrayBuffer) =>
        done(marker + 'blob~~local_forage_type~' + value.type + '~' + bufferToString(data)),
      (error: unknown) => done(null, error),
    )
    return
  }
  let result: string
  try {
    if (type === 'ArrayBuffer') result = marker + 'arbf' + bufferToString(value)
    else if (ArrayBuffer.isView(value)) {
      const tag = Object.keys(kinds).find((key) => kinds[key].name === type)
      if (!tag) throw new TypeError('Unsupported binary type')
      result = marker + tag + bufferToString(value.buffer as ArrayBuffer)
    } else result = JSON.stringify(value)
  } catch (error) {
    done(null, error)
    return
  }
  done(result)
}

export function deserialize(text: string): any {
  if (!text.startsWith(marker)) return JSON.parse(text)
  const kind = text.slice(marker.length, marker.length + 4)
  const payload = text.slice(marker.length + 4)
  if (kind === 'blob') {
    const mime = /^~~local_forage_type~([^~]*)~/.exec(payload)
    return new Blob([stringToBuffer(payload.slice(mime?.[0].length ?? 0))], { type: mime?.[1] })
  }
  const bytes = stringToBuffer(payload)
  if (kind === 'arbf') return bytes
  if (!Object.hasOwn(kinds, kind)) throw new TypeError('Unknown binary type')
  return new kinds[kind](bytes)
}

export const serializer = { serialize, deserialize, stringToBuffer, bufferToString }
