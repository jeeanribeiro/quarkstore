import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { metadata } from './packages.mjs'

// Core shares source with RC4. The migration packages implement their own driver contracts.
// Bundle them separately so each tarball works without its siblings.
const specs = {
  core: { source: 'quarkstore', entry: 'index', types: ['engine', 'store'], limit: 3000 },
  localforage: { source: 'localforage', entry: 'index', types: [], limit: 6000 },
  'idb-keyval': { source: 'idb-keyval', entry: 'index', types: [] },
}

for (const id of ['idb-keyval', 'localforage'])
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'packages/' + id], {
    stdio: 'inherit',
  })

const sizes = {}
for (const id of Object.keys(specs)) {
  const { dir, pkg } = metadata(id)
  const { source, entry, types, limit } = specs[id]
  const root = 'packages/' + source
  const out = dir + '/dist/'
  mkdirSync(out, { recursive: true })
  copyFileSync('LICENSE', dir + '/LICENSE')
  for (const format of ['esm', 'cjs']) {
    const commonJS = format === 'cjs'
    const direct = id === 'localforage' && commonJS
    const ext = commonJS ? '.cjs' : '.js'
    await build({
      format,
      entryPoints: [root + '/src/' + entry + '.ts'],
      target: 'es2020',
      bundle: true,
      outfile: out + 'index' + ext,
      // require('localforage') returns the instance directly.
      footer: direct ? { js: 'module.exports = module.exports.default' } : undefined,
    })
    for (const name of [entry, ...types]) {
      const type = readFileSync(root + '/dist/' + name + '.d.ts', 'utf8')
      const file = out + (name === entry ? 'index' : name) + (commonJS ? '.d.cts' : '.d.ts')
      if (direct) {
        if (name === entry)
          writeFileSync(
            file,
            "declare const instance: typeof import('./index.js').default\nexport = instance\n",
          )
      } else if (commonJS || root !== dir) {
        writeFileSync(file, commonJS ? type.replaceAll(".js'", ".cjs'") : type)
      }
    }
  }
  // Measure the full public API using the same bundler settings as the RC4 report.
  async function measure(name) {
    const result = await build({
      stdin: {
        contents: 'import * as lib from "' + name + '";export {lib}',
        resolveDir: process.cwd(),
      },
      target: 'es2020',
      bundle: true,
      minify: true,
      format: 'esm',
      write: false,
      legalComments: 'none',
    })
    const js = result.outputFiles[0].contents
    const gzip = gzipSync(js, { level: 9 }).length
    return { min: js.length, gzip }
  }
  const size = (sizes[pkg.name] = await measure(pkg.name))
  const { gzip } = size
  if (id === 'idb-keyval') {
    const reference = (sizes[id] = await measure(id))
    if (size.min >= reference.min || size.gzip >= reference.gzip)
      throw Error('idb-keyval preview must beat the pinned original in both size measurements')
  }
  if (limit && gzip > limit) throw Error(pkg.name + ' exceeds its size budget')
}
console.table(sizes)
mkdirSync('artifacts', { recursive: true })
writeFileSync('artifacts/scoped-sizes.json', JSON.stringify(sizes, null, 2) + '\n')
