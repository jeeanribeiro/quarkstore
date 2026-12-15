import { readFileSync } from 'node:fs'
import { run, sha, save, engines, args } from './tools.mjs'
const files = Object.fromEntries(
  ['index.js', 'worker.js', 'dist/codec.wasm'].map((f) => [
    '/' + f,
    readFileSync('packages/wasm/' + f),
  ]),
)
const bench = args.includes('--bench')
const quick = args.includes('--quick')
if (bench) {
  files['/benchmark.js'] = readFileSync('bench/advanced/codec-browser.js')
  files['/fixtures.js'] = readFileSync('lab/fixture.js')
  files['/gzip-worker.js'] = readFileSync('bench/advanced/gzip-worker.js')
}
const summary = {
  sources: Object.fromEntries(Object.entries(files).map(([name, value]) => [name, sha(value)])),
  engines: {},
}
for (const engine of engines) {
  summary.engines[engine] = await run(engine, files, async (page, version) => {
    const data = bench
      ? await page.evaluate(async (quick) => (await import('/benchmark.js')).measure(quick), quick)
      : await page.evaluate(async () => {
          const { createCodec, createWorkerCodec } = await import('/index.js')
          const [inline, second] = await Promise.all([createCodec(), createCodec()])
          const worker = createWorkerCodec()
          let count = 0
          function check(t) {
            if (!t) throw Error('Failed check ' + count)
            count++
          }
          const fails = (p) =>
            p.then(
              () => false,
              () => true,
            )
          try {
            const coldBytes = second.memoryBytes()
            inline.encode(new Uint8Array(4 * 1024 * 1024))
            check(second.memoryBytes() === coldBytes && inline.memoryBytes() > coldBytes)
            check(second.decodeText(inline.encodeText('shared module')) === 'shared module')
            const text = '🦀 UTF-8 '.repeat(20000)
            const zipped = await worker.encodeText(text)
            check(zipped[3] === 1 && inline.decodeText(zipped) === text)
            check((await worker.decodeText(inline.encodeText(text))) === text)
            const bytes = new Uint8Array(600)
            crypto.getRandomValues(bytes)
            const copy = bytes.slice()
            const frame = await worker.encode(bytes, { transfer: true })
            check(bytes.byteLength === 0 && frame[3] === 0)
            const output = await worker.decode(frame)
            check(frame.byteLength === 612 && copy.every((v, i) => v === output[i]))
            check(
              (await fails(worker.encode(copy.subarray(1), { transfer: true }))) && copy.length === 600,
            )
            frame[11] ^= 1
            check(await fails(worker.decode(frame)))
            const many = await Promise.all(
              Array.from({ length: 25 }, (_, i) => worker.encodeText(String(i))),
            )
            check(many.every((x, i) => inline.decodeText(x) === String(i)))
            check((await worker.memoryBytes()) > 0)
            const pending = worker.encode(copy)
            worker.close()
            check(await fails(pending))
            check(await fails(worker.decode(zipped)))
          } finally {
            worker.close()
          }
          return { passed: count }
        })
    return { version, ...data }
  })
  console.log(
    engine,
    bench
      ? summary.engines[engine].rows.length + ' measurements'
      : summary.engines[engine].passed + ' checks passed',
  )
  save(bench ? 'wasm-roundtrip' + (quick ? '-quick' : '') : 'wasm-browser', summary)
}
