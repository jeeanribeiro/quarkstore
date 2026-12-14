import { codec } from './codec.js'
import { createStore } from 'quarkstore-idb'
const encoder = new TextEncoder(),
  decoder = new TextDecoder('utf-8', { fatal: true })
const now = () => performance.now(),
  heap = () => performance.memory?.usedJSHeapSize ?? null
function fixture(kind, size) {
  let seed = 921351
  function random() {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return seed >>> 0
  }
  if (kind === 'binary') {
    const source = new Uint8Array(size)
    for (let i = 0; i < size; i++) source[i] = random() & 255
    return {
      source,
      verify: (value) =>
        value instanceof Uint8Array && value.length === size && source.every((v, i) => value[i] === v),
    }
  }
  const source = { rows: [], extra: '' }
  const groups = ['hardware', 'smart home', 'peripherals', 'office', 'audio', 'electronics']
  let used = JSON.stringify(source).length
  for (let i = 0; ; i++) {
    const category = groups[random() % groups.length]
    const sku = random().toString(36)
    const row = {
      id: i,
      sku,
      category,
      title: category + ' model ' + sku,
      priceCents: random() % 200000,
      active: !!(i % 3),
      tags: [category, 'stock-' + (i % 17)],
      description:
        'Available for store pickup or delivery. Batch ' + random().toString(16) + ' tracked online.',
    }
    const n = JSON.stringify(row).length + (i ? 1 : 0)
    if (used + n > size) break
    source.rows.push(row)
    used += n
  }
  source.extra = 'x'.repeat(size - used)
  const json = JSON.stringify(source)
  if (encoder.encode(json).length !== size) throw Error('Invalid fixture')
  return { source, verify: (v) => JSON.stringify(v) === json }
}
async function openModule(name) {
  const a = now(),
    response = await fetch('/' + name + '.wasm'),
    bytes = await response.arrayBuffer(),
    b = now()
  const mod = await WebAssembly.compile(bytes),
    c = now()
  const instance = await WebAssembly.instantiate(mod),
    d = now()
  const api = codec(name, instance)
  const initialLinearBytes = api.memory()
  const sample = encoder.encode('{"id":12,"title":"São Paulo 🚀","flags":[true,false,null]}')
  const copy = api.decode(api.encode(sample), sample.length)
  if (decoder.decode(copy) !== decoder.decode(sample)) throw Error('Invalid codec ' + name)
  return {
    mod,
    startup: {
      fetchMs: b - a,
      compileMs: c - b,
      instanceMs: d - c,
      firstRoundTripMs: now() - d,
      initialLinearBytes,
      afterFirstBytes: api.memory(),
    },
  }
}
async function gzip(bytes, decode = false) {
  const stream = decode ? new DecompressionStream('gzip') : new CompressionStream('gzip')
  return new Uint8Array(
    await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer(),
  )
}
function transformInput(algorithm, kind, api, value) {
  if (algorithm === 'native') return value
  const bytes = kind === 'catalog' ? encoder.encode(JSON.stringify(value)) : value
  if (algorithm === 'utf8') return bytes
  if (algorithm === 'gzip') return gzip(bytes)
  const chunk = api.encode(bytes)
  const output = new Uint8Array(chunk.length + 4)
  new DataView(output.buffer).setUint32(0, bytes.length, true)
  output.set(chunk, 4)
  return output
}
function transformOutput(algorithm, kind, api, value) {
  if (algorithm === 'native') return value
  const finish = (bytes) => (kind === 'catalog' ? JSON.parse(decoder.decode(bytes)) : bytes)
  if (algorithm === 'utf8') return finish(value)
  if (algorithm === 'gzip') return gzip(value, true).then(finish)
  return finish(
    api.decode(value.subarray(4), new DataView(value.buffer, value.byteOffset, 4).getUint32(0, true)),
  )
}
export async function run({ sizes, rounds }) {
  const modules = {},
    startup = {},
    rows = []
  for (const method of ['lz4', 'zstd', 'msgpack']) {
    const info = await openModule(method)
    modules[method] = info.mod
    startup[method] = info.startup
  }
  const name = 'qs-lab-' + crypto.randomUUID(),
    db = createStore({ name })
  try {
    await db.count()
    for (const size of sizes)
      for (const kind of ['catalog', 'binary']) {
        const { source, verify } = fixture(kind, size)
        const methods =
          kind === 'catalog' ? ['native', 'utf8', 'lz4', 'zstd', 'msgpack'] : ['native', 'lz4', 'zstd']
        if (typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined')
          methods.push('gzip')
        const apis = {}
        for (const method of methods)
          if (modules[method])
            apis[method] = codec(method, await WebAssembly.instantiate(modules[method]))
        for (let round = -1; round < rounds; round++)
          for (let i = 0; i < methods.length; i++) {
            const method = methods[(i + round + 1) % methods.length],
              api = apis[method]
            await db.clear()
            const h0 = heap(),
              t0 = now()
            const record = await transformInput(method, kind, api, source)
            const t1 = now(),
              h1 = heap()
            await db.set('record', record)
            const t2 = now(),
              h2 = heap()
            const saved = await db.get('record')
            const t3 = now(),
              h3 = heap()
            const decoded = await transformOutput(method, kind, api, saved)
            const t4 = now(),
              h4 = heap()
            if (!verify(decoded)) throw Error('Bad round trip: ' + kind + ' ' + size + ' ' + method)
            if (round >= 0)
              rows.push({
                kind,
                size,
                method,
                round,
                encode: t1 - t0,
                write: t2 - t1,
                read: t3 - t2,
                decode: t4 - t3,
                total: t4 - t0,
                bytes: method === 'native' && kind === 'catalog' ? null : record.byteLength,
                wasmBytes: api?.memory() ?? 0,
                heapDelta: h0 === null ? null : Math.max(h0, h1, h2, h3, h4) - h0,
              })
          }
        console.log('verified', kind, size)
      }
    return { rows, startup }
  } finally {
    db.close()
    await new Promise((resolve, reject) => {
      const req = indexedDB.deleteDatabase(name)
      req.onsuccess = resolve
      req.onerror = () => reject(req.error)
    })
  }
}
