// Measure task dispatch delay separately so instrumentation never enters
// the timed storage benchmarks. This is a responsiveness proxy, not FPS.
import { readFileSync } from 'node:fs'
import { engines, run, save, sha } from './tools.mjs'
const files = Object.fromEntries(
  ['index.js', 'worker.js', 'dist/codec.wasm'].map((name) => [
    '/' + name,
    readFileSync('packages/wasm/' + name),
  ]),
)
files['/fixture.js'] = readFileSync('lab/fixture.js')
async function measure() {
  const { createCodec, createWorkerCodec } = await import('/index.js')
  const { fixture } = await import('/fixture.js')
  const start = performance.now()
  const inline = await createCodec()
  const loaded = performance.now()
  const cached = await createCodec()
  const warm = performance.now()
  const worker = createWorkerCodec()
  await worker.memoryBytes()
  const ready = performance.now()
  const { port1, port2 } = new MessageChannel()
  const rows = []
  try {
    for (const size of [1000, 10000, 100000, 1000000, 10000000]) {
      for (const kind of ['catalog', 'binary']) {
        const { source, verify } = fixture(kind, size)
        const json = kind === 'catalog'
        const payload = json ? JSON.stringify(source) : source
        for (let round = -1; round < 6; round++) {
          for (let i = 0; i < 2; i++) {
            const remote = (i + round + 1) % 2 === 1
            const input = json ? payload : payload.slice()
            const t0 = performance.now()
            const dispatched = new Promise((resolve) => {
              port1.onmessage = () => resolve(performance.now() - t0)
              port2.postMessage(1)
            })
            let output
            if (remote) {
              output = json
                ? await worker.decodeText(await worker.encodeText(input), { transfer: true })
                : await worker.decode(await worker.encode(input, { transfer: true }), {
                    transfer: true,
                  })
            } else
              output = json
                ? inline.decodeText(inline.encodeText(input))
                : inline.decode(inline.encode(input))
            const total = performance.now() - t0
            const delay = await dispatched
            if (!verify(json ? JSON.parse(output) : output)) throw Error('Round trip failed')
            if (round >= 0)
              rows.push({ size, kind, round, mode: remote ? 'transfer' : 'inline', total, delay })
          }
        }
      }
    }
    return {
      startup: { cold: loaded - start, warm: warm - loaded, worker: ready - warm },
      memory: {
        inline: inline.memoryBytes(),
        worker: await worker.memoryBytes(),
        unused: cached.memoryBytes(),
      },
      rows,
    }
  } finally {
    port1.close()
    port2.close()
    worker.close()
  }
}
const summary = {
  inputs: Object.fromEntries(Object.entries(files).map(([name, value]) => [name, sha(value)])),
  engines: {},
}
for (const engine of engines) {
  const result = (summary.engines[engine] = await run(engine, files, async (page, version) => ({
    version,
    ...(await page.evaluate(measure)),
  })))
  console.log(engine, result.rows.length, 'verified dispatch measurements')
  save('responsiveness', summary)
}
