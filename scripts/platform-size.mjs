import { build } from 'esbuild'
import { rollup } from 'rollup'
import { minify } from 'terser'
import { gzipSync, brotliCompressSync } from 'node:zlib'
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { metadata } from './packages.mjs'
const modules = {
  DB: ['db'],
  'DB + live': ['db', 'reactive'],
  Migration: ['db/migrate'],
  React: ['react'],
  Vue: ['vue'],
  Svelte: ['svelte'],
  'Sync client': ['sync'],
  DevTools: ['devtools'],
  'Wasm JS': ['wasm', 'wasm/frames'],
  Dexie: ['dexie'],
  'Dexie adapter': ['@quarkstore/dexie'],
}
const result = {}
const metrics = (code) => ({
  min: Buffer.byteLength(code),
  gzip: gzipSync(code, { level: 9 }).length,
  brotli: brotliCompressSync(code).length,
})
const external = ['react', 'vue', 'svelte/store']
const resolve = (name) => {
  if (name === 'dexie')
    return createRequire(import.meta.url)
      .resolve('dexie')
      .replace(/dexie\.js$/, 'dexie.mjs')
  if (name === '@noble/hashes/crypto')
    return createRequire(import.meta.url)
      .resolve('@noble/hashes/sha256')
      .replace(/sha256\.js$/, 'esm/crypto.js')
  if (name.startsWith('@noble/'))
    return createRequire(import.meta.url)
      .resolve(name)
      .replace('hashes\\', 'hashes\\esm\\')
      .replace('hashes/', 'hashes/esm/')
  const [id, sub] = name.slice(12).split('/')
  const { dir, pkg } = metadata(id)
  const file = pkg.exports[sub ? './' + sub : '.'].import
  return createRequire(import.meta.url).resolve('../' + dir + '/' + (file.default ?? file))
}
for (const [label, entries] of Object.entries(modules)) {
  const code = entries
    .map((name) =>
      name === 'dexie' || name === '@quarkstore/dexie'
        ? 'export {default as Dexie} from "' + name + '"'
        : 'export * from "@quarkstore/' + name + '"',
    )
    .join('\n')
  const es = await build({
    stdin: { contents: code, resolveDir: process.cwd() },
    external,
    format: 'esm',
    target: 'es2022',
    bundle: true,
    tsconfigRaw: {},
    write: false,
    minify: true,
  })
  const bundle = await rollup({
    input: 'entry',
    external,
    plugins: [
      {
        name: 'platform',
        resolveId(id) {
          if (id === 'entry') return id
          if (id.startsWith('@') || id === 'dexie') return resolve(id)
        },
        load(id) {
          if (id === 'entry') return code
        },
      },
    ],
  })
  const generated = await bundle.generate({ format: 'es' })
  const compact = await minify(generated.output[0].code, { module: true, compress: { passes: 3 } })
  result[label] = { esbuild: metrics(es.outputFiles[0].contents), rollup: metrics(compact.code) }
  await bundle.close()
}
if (process.argv.includes('--wasm'))
  result['Wasm binary'] = { esbuild: metrics(readFileSync('packages/wasm/dist/codec.wasm')) }
const out = process.env.OUTPUT || 'bench/db'
mkdirSync(out, { recursive: true })
console.log(result)
writeFileSync(out + '/sizes.json', JSON.stringify(result, null, 2) + '\n')
