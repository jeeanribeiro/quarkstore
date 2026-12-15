import { performance } from 'node:perf_hooks'
import { readFileSync, writeFileSync } from 'node:fs'
import { gzipSync, brotliCompressSync } from 'node:zlib'
import { resolve } from 'node:path'

import { createHash } from 'node:crypto'
import { strict as assert } from 'node:assert'
import { createCodec } from '../../packages/wasm/index.js'
import { fixture } from '../../lab/fixture.js'
import { build } from 'esbuild'
import { minify } from 'terser'
const size = (b) => [
  Buffer.byteLength(b),
  gzipSync(b, { level: 9 }).length,
  brotliCompressSync(b).length,
]
const codecs = {},
  levels = ['scalar', 'O3', 'Os', 'Oz', 'simd'],
  result = { node: process.version, wasm: {}, sizes: {}, timings: [] }
for (const key of levels) {
  const b = readFileSync(resolve('artifacts/wasm/' + key + '.wasm'))
  if (key === 'Oz') assert.deepEqual(b, readFileSync('packages/wasm/dist/codec.wasm'))
  codecs[key] = await createCodec(b)
  result.wasm[key] = { size: size(b), sha256: createHash('sha256').update(b).digest('hex') }
}
let seed = 192
for (let i = 0; i < 3000; i++) {
  const source = Uint8Array.from({ length: i * 3 }, (_, k) =>
    i % 2 ? k % 19 : (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) >>> 24,
  )
  const encoded = codecs.scalar.encode(source)
  const api = codecs[levels[i % levels.length]]
  assert.deepEqual(api.decode(encoded), source)
  assert.deepEqual(api.encode(source), encoded)
  encoded[8 + (i % 4)] ^= 1
  assert.throws(() => api.decode(encoded))
}
result.interop = 3000
result.corruption = 3000
const median = (a) =>
  +a
    .slice()
    .sort((a, b) => a - b)
    [Math.ceil(a.length / 2) - 1].toFixed(4)
for (const n of [1000, 100000, 1000000, 10000000])
  for (const kind of ['json', 'binary']) {
    const { source } = fixture(kind, n)
    const data = kind === 'binary' ? source : new TextEncoder().encode(JSON.stringify(source))
    const repeat = Math.max(1, Math.floor(800000 / n))
    const times = Object.fromEntries(levels.map((k) => [k, []]))
    const frame = codecs.scalar.encode(data)
    for (let trial = -4; trial < 15; trial++)
      for (let i = 0; i < levels.length; i++) {
        const k = levels[(i + trial + levels.length) % levels.length],
          api = codecs[k]
        let encoded, decoded
        const start = performance.now()
        for (let j = 0; j < repeat; j++) {
          encoded = api.encode(data)
          decoded = api.decode(encoded)
        }
        const elapsed = (performance.now() - start) / repeat
        assert.deepEqual(decoded, data)
        assert.deepEqual(encoded, frame)
        if (trial >= 0) times[k].push(elapsed)
      }
    const p50 = Object.fromEntries(levels.map((k) => [k, median(times[k])]))
    result.timings.push({ kind, n, repeat, p50, encoded: frame.length, times })
  }
console.log(Object.fromEntries(levels.map((k) => [k, result.wasm[k].size])))
console.table(result.timings.map(({ kind, n, p50 }) => ({ kind, n, ...p50 })))
for (const pkg of [
  'idb-keyval',
  '@quarkstore/idb-keyval',
  '@quarkstore/idb-keyval/compact',
  'idb',
  '@quarkstore/idb',
  '@quarkstore/core',
  '@quarkstore/localforage',
  'localforage',
  '@quarkstore/dexie',
  'dexie',
]) {
  const exports = pkg.includes('idb-keyval')
    ? ['*', 'get,set', 'get,set,getMany,setMany,createStore']
    : ['*']
  for (const pick of exports) {
    const input =
      pick === '*'
        ? 'import * as lib from "' + pkg + '";export {lib}'
        : 'export {' + pick + '} from "' + pkg + '"'
    const config = {
      stdin: { contents: input, resolveDir: process.cwd() },
      bundle: true,
      target: 'es2020',
      format: 'esm',
      write: false,
      legalComments: 'none',
      logLevel: 'silent',
    }
    const bundle = async (opts) => (await build({ ...config, ...opts })).outputFiles[0].text
    const es = await bundle({ minify: true })
    const source = await bundle({})
    const terser = await minify(source, {
      module: true,
      ecma: 2020,
      mangle: { reserved: ['$', '$$'] },
      compress: { passes: 3 },
      format: { comments: false },
    })
    const modern = await bundle({ minify: true, target: 'es2022' })
    result.sizes[pkg + ' ' + pick] = {
      esbuild: size(es),
      terser: size(terser.code),
      es2022: size(modern),
    }
  }
}
console.table(
  Object.fromEntries(
    Object.entries(result.sizes).map(([name, d]) => [
      name,
      { gzip: d.esbuild[1], terser: d.terser[1], es2022: d.es2022[1], br: d.esbuild[2] },
    ]),
  ),
)
writeFileSync('artifacts/variants.json', JSON.stringify(result, null, 2))
