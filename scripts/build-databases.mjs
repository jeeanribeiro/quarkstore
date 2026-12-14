import { dexieBuild } from '../packages/dexie/src/build.mjs'
import { build } from 'esbuild'
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { resolve } from 'node:path'
const sizes = {}
const read = (p) => readFileSync(p, 'utf8')
const idb = 'packages/idb/dist'
mkdirSync(idb, { recursive: true })
if (JSON.parse(read('node_modules/idb/package.json')).version !== '8.0.4')
  throw Error('Unexpected idb declarations')
// Keep the original public types, including all schema overloads and augmentations.
for (const file of readdirSync('node_modules/idb/build').filter((v) => v.endsWith('.d.ts'))) {
  const content = read('node_modules/idb/build/' + file)
  writeFileSync(idb + '/' + file, content)
  writeFileSync(
    idb + '/' + file.replace('.ts', '.cts'),
    content.replaceAll(".js'", ".cjs'").replaceAll('.js"', '.cjs"'),
  )
}
for (const [format, filename] of [
  ['esm', 'index.js'],
  ['cjs', 'index.cjs'],
  ['iife', 'umd.js'],
]) {
  await build({
    entryPoints: ['packages/idb/src/index.js'],
    bundle: true,
    target: 'es2020',
    format,
    globalName: format === 'iife' ? 'idb' : undefined,
    outfile: idb + '/' + filename,
  })
}

async function measure(name, entry) {
  const {
    outputFiles: [{ contents }],
  } = await build({
    stdin: { contents: 'export * from "' + entry + '"', resolveDir: resolve('.') },
    bundle: true,
    format: 'esm',
    minify: true,
    write: false,
    target: 'es2020',
    legalComments: 'none',
  })
  sizes[name] = { min: contents.length, gzip: gzipSync(contents, { level: 9 }).length }
}
await measure('idb', 'idb')
await measure('@quarkstore/idb', './packages/idb/dist/index.js')
await dexieBuild()
await measure('dexie', 'dexie')
await measure('@quarkstore/dexie', './packages/dexie/dist/index.js')
console.table(sizes)
mkdirSync('artifacts', { recursive: true })
writeFileSync('artifacts/database-sizes.json', JSON.stringify(sizes, null, 2) + '\n')
