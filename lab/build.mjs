import { execFileSync } from 'node:child_process'
import { gzipSync } from 'node:zlib'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
const dist = 'lab/dist/'
mkdirSync(dist, { recursive: true })
const sizes = {}
function record(name, bytes) {
  sizes[name] = {
    bytes: bytes.length,
    gzip: gzipSync(bytes, { level: 9 }).length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
  writeFileSync(dist + name, bytes)
}
for (const feature of ['lz4', 'zstd', 'msgpack']) {
  execFileSync(
    'cargo',
    [
      'build',
      '--locked',
      '--release',
      '--manifest-path',
      'lab/rust/Cargo.toml',
      '--target',
      'wasm32-unknown-unknown',
      '--features',
      feature,
    ],
    {
      stdio: 'inherit',
      env: { CC_wasm32_unknown_unknown: 'clang', AR_wasm32_unknown_unknown: 'llvm-ar', ...process.env },
    },
  )
  const bytes = readFileSync(
    'lab/rust/target/wasm32-unknown-unknown/release/quarkstore_experiment.wasm',
  )
  const mod = new WebAssembly.Module(bytes)
  const imports = WebAssembly.Module.imports(mod)
  if (imports.length) throw Error('Unexpected imports ' + JSON.stringify(imports))
  record(feature + '.wasm', bytes)
}
const js = await build({
  entryPoints: ['lab/codec.js'],
  format: 'esm',
  bundle: true,
  minify: true,
  write: false,
})
record('codec.js', js.outputFiles[0].contents)
console.table(sizes)
writeFileSync(dist + 'sizes.json', JSON.stringify(sizes, null, 2) + '\n')
