import { createCodec, createWorkerCodec } from './index.js'
import { fixture } from './fixtures.js'
const time = () => performance.now()
const utf8 = new TextEncoder()
const text = new TextDecoder('utf-8', { fatal: true })
const transfer = { transfer: true }

function request(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}
function put(db, data) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('records', 'readwrite')
    tx.onabort = () => reject(tx.error)
    tx.oncomplete = () => resolve()
    tx.objectStore('records').put(data, 1)
  })
}

export async function measure(quick) {
  const open = indexedDB.open('codec-bench', 1)
  open.onupgradeneeded = () => open.result.createObjectStore('records')
  const db = await request(open)
  const start = time()
  const inline = await createCodec()
  const mainMs = time() - start
  const beforeWorker = time()
  const worker = createWorkerCodec()
  await worker.memoryBytes()
  const workerMs = time() - beforeWorker
  const streams = new Map()
  for (const format of ['gzip', 'brotli', 'zstd']) {
    try {
      new CompressionStream(format)
      new DecompressionStream(format)
      streams.set(
        format + '-transfer',
        createWorkerCodec(new Worker('./gzip-worker.js?format=' + format, { type: 'module' })),
      )
    } catch {
      /* Unsupported in this browser. Keep persisted frames portable. */
    }
  }
  const rows = []
  try {
    for (const n of quick ? [1000, 100000] : [1000, 10000, 100000, 1000000, 10000000]) {
      for (const kind of ['catalog', 'binary']) {
        const { source, verify } = fixture(kind, n)
        const json = kind === 'catalog'
        const modes = [
          'native',
          ...(json ? ['utf8'] : []),
          'wasm',
          'worker-copy',
          'worker-transfer',
          ...streams.keys(),
        ]
        const samples = Object.fromEntries(modes.map((k) => [k, []]))
        for (let round = -1; round < (quick ? 1 : 5); round++) {
          for (let i = 0; i < modes.length; i++) {
            const mode = modes[(i + round + 1) % modes.length]
            const native = mode === 'native'
            const transfers = mode.endsWith('-transfer')
            const api = streams.get(mode) ?? worker
            const opts = transfers ? transfer : undefined
            // Each binary trial owns identical input. A transferred buffer cannot be reused.
            const input = json ? source : source.slice()
            let value = input
            const start = time()
            if (!native) {
              if (json) value = JSON.stringify(value)
              if (mode === 'wasm') value = json ? inline.encodeText(value) : inline.encode(value)
              else {
                if (json) value = utf8.encode(value)
                if (mode !== 'utf8') value = await api.encode(value, opts)
              }
            }
            const encoded = time()
            const bytes = native && json ? null : value.byteLength
            await put(db, value)
            const committed = time()
            let result = await request(db.transaction('records').objectStore('records').get(1))
            const read = time()
            if (!native) {
              if (mode === 'wasm') result = json ? inline.decodeText(result) : inline.decode(result)
              else {
                if (mode !== 'utf8') result = await api.decode(result, opts)
                if (json) result = text.decode(result)
              }
              if (json) result = JSON.parse(result)
            }
            const end = time()
            if (!verify(result)) throw Error('Corrupt round trip ' + [kind, n, mode])
            if (round >= 0)
              samples[mode].push({
                encode: encoded - start,
                write: committed - encoded,
                read: read - committed,
                decode: end - read,
                total: end - start,
                bytes,
              })
          }
        }
        for (const mode of modes) {
          const s = samples[mode]
          const totals = s.map((x) => x.total).sort((a, b) => a - b)
          const wasmBytes =
            mode === 'wasm'
              ? inline.memoryBytes()
              : mode.startsWith('worker-')
                ? await worker.memoryBytes()
                : null
          rows.push({
            kind,
            n,
            mode,
            bytes: s[0].bytes,
            wasmBytes,
            p50: totals[Math.ceil(totals.length * 0.5) - 1],
            p95: totals[Math.ceil(totals.length * 0.95) - 1],
            samples: s,
          })
        }
      }
      console.log('QS: validated both fixtures through ' + n + ' bytes')
    }
    return { mainMs, workerMs, rows }
  } finally {
    worker.close()
    for (const codec of streams.values()) codec.close()
    db.close()
    await request(indexedDB.deleteDatabase('codec-bench'))
  }
}
