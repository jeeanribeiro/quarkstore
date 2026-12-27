import { build } from 'esbuild'
import { rollup } from 'rollup'
import { minify } from 'terser'
import { gzipSync, brotliCompressSync } from 'node:zlib'
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { metadata } from './packages.mjs'
const from = (name, names = '*') =>
  'export ' + (names === '*' ? names : '{ ' + names + ' }') + ' from "' + name + '"\n'
// An app pays for what it imports. Related rows and totals are functions of their own.
const db = (...names) => from('@quarkstore/db', ['database', 'table', ...names].join(', '))
const related = ['include', 'one', 'list', 'many']
const modules = {
  DB: db(),
  'DB + live': db() + from('@quarkstore/reactive'),
  'DB + related rows': db(...related),
  'DB + totals': db('summarize'),
  'DB + live, related rows and totals': from('@quarkstore/db') + from('@quarkstore/reactive'),
  Migration: from('@quarkstore/db/migrate'),
  React: from('@quarkstore/react'),
  Vue: from('@quarkstore/vue'),
  Svelte: from('@quarkstore/svelte'),
  'TanStack DB': from('@quarkstore/tanstack-db'),
  'Sync client': from('@quarkstore/sync'),
  DevTools: from('@quarkstore/devtools'),
  'Wasm JS': from('@quarkstore/wasm') + from('@quarkstore/wasm/frames'),
  Dexie: from('dexie', 'default as Dexie'),
  'Dexie adapter': from('@quarkstore/dexie', 'default as Dexie'),
}
// The rows of the bindings leave the database out. The app imports it anyway.
const bindings = ['React', 'Vue', 'Svelte', 'TanStack DB']
const result = {}
const metrics = (code) => ({
  min: Buffer.byteLength(code),
  gzip: gzipSync(code, { level: 9 }).length,
  brotli: brotliCompressSync(code).length,
})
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
for (const [label, code] of Object.entries(modules)) {
  const external = [
    'react',
    'vue',
    'svelte/store',
    '@tanstack/db',
    ...(bindings.includes(label) ? ['@quarkstore/db'] : []),
  ]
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
