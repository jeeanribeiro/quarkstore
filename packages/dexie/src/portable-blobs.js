// Explicit storage format for databases in browsers without native Blob writes.
// Map is never a valid IDB key. A Blob used to be non-indexable and stays so.
import Dexie from './index.js'
const tag = 'QuarkStore.Blob.1:1fd7df6f-8baf-4ce6-bb7b-4aa0beb40b6f'
function convert(input, reads) {
  const seen = new Map()
  function visit(x) {
    if (!x || typeof x !== 'object') return x
    if (seen.has(x)) return seen.get(x)
    if (x instanceof Blob) {
      if (!reads) return x
      const meta = [x.type]
      if (typeof File !== 'undefined' && x instanceof File) meta.push(x.name, x.lastModified)
      const encoded = new Map([[tag, meta]])
      seen.set(x, encoded)
      reads.push(x.arrayBuffer().then((data) => meta.unshift(data)))
      return encoded
    }
    if (x instanceof Map) {
      let map = x
      if (!reads && x.size === 1 && x.has(tag)) {
        const data = x.get(tag)
        if (Array.isArray(data) && data[0] instanceof ArrayBuffer && typeof data[1] === 'string') {
          const [bytes, type, name, lastModified] = data
          const blob =
            data.length === 4
              ? new File([bytes], name, { type, lastModified })
              : new Blob([bytes], { type })
          seen.set(x, blob)
          return blob
        }
        if (data instanceof Map) map = data
      }
      const entries = new Map()
      const out = reads && x.has(tag) ? new Map([[tag, entries]]) : entries
      seen.set(x, out)
      for (const [key, value] of map) entries.set(visit(key), visit(value))
      return out
    }
    if (x instanceof Set) {
      const result = new Set()
      seen.set(x, result)
      for (const v of x) result.add(visit(v))
      return result
    }
    const array = Array.isArray(x)
    if (!array && Object.prototype.toString.call(x) !== '[object Object]') return x
    const out = array ? new Array(x.length) : {}
    seen.set(x, out)
    for (const key of Object.keys(x)) {
      Object.defineProperty(out, key, {
        value: visit(x[key]),
        enumerable: true,
        writable: true,
        configurable: true,
      })
    }
    return out
  }
  return visit(input)
}
const decode = (x) => convert(x)
export function portableBlobs(db) {
  db.use({
    stack: 'dbcore',
    name: 'QuarkStore portable blobs',
    level: -1,
    create(core) {
      return {
        ...core,
        table(name) {
          const down = core.table(name)
          return {
            ...down,
            mutate(req) {
              if (!req.values) return down.mutate(req)
              const reads = []
              const values = req.values.map((x) => convert(x, reads))
              const write = () => down.mutate({ ...req, values })
              return reads.length ? Dexie.waitFor(Promise.all(reads)).then(write) : write()
            },
            get: (req) => down.get(req).then(decode),
            getMany: (req) => down.getMany(req).then(decode),
            query: (req) =>
              down
                .query(req)
                .then((response) =>
                  req.values ? { ...response, result: decode(response.result) } : response,
                ),
            openCursor: (req) =>
              down.openCursor(req).then((cursor) => {
                if (!cursor || !req.values) return cursor
                let last, decoded
                return new Proxy(cursor, {
                  get(target, key) {
                    if (key !== 'value') return Reflect.get(target, key, target)
                    const value = target.value
                    if (last !== value) {
                      last = value
                      decoded = decode(value)
                    }
                    return decoded
                  },
                })
              }),
          }
        },
      }
    },
  })
}

// Probe a private database, including persistence across connections.
// No application records or schemas are touched by this diagnostic.
export async function probeNativeBlobs(factory = indexedDB) {
  const name = 'qs-blob-probe-' + Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
  const wait = (req) =>
    new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
  let db,
    created = false
  try {
    const open = factory.open(name)
    open.onupgradeneeded = () => {
      created = true
      open.result.createObjectStore('probe')
    }
    db = await wait(open)
    if (!created) throw Error('Probe database collision')
    const type = 'application/octet-stream'
    const parts = [Uint8Array.of(0, 255, 128)]
    const tx = db.transaction('probe', 'readwrite')
    const committed = new Promise((resolve, reject) => {
      tx.oncomplete = resolve
      tx.onabort = () => reject(tx.error ?? new DOMException('', 'AbortError'))
      try {
        tx.objectStore('probe').put(
          [new Blob(parts, { type }), new File(parts, 'probe.bin', { type, lastModified: 1234 })],
          1,
        )
      } catch (error) {
        tx.abort()
        reject(error)
      }
    })
    await committed
    db.close()
    db = await wait(factory.open(name))
    const [blob, file] = await wait(db.transaction('probe').objectStore('probe').get(1))
    const valid = async (part) =>
      part instanceof Blob &&
      part.type === type &&
      new Uint8Array(await part.arrayBuffer()).join() === '0,255,128'
    return (
      file instanceof File &&
      file.name === 'probe.bin' &&
      file.lastModified === 1234 &&
      (await valid(file)) &&
      (await valid(blob))
    )
  } catch (error) {
    if (['DataCloneError', 'UnknownError', 'NotReadableError'].includes(error?.name)) return false
    throw error
  } finally {
    db?.close()
    if (created) await wait(factory.deleteDatabase(name))
  }
}
