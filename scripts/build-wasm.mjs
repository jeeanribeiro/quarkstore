import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'
const root = 'packages/wasm/'
const manifest = ['--manifest-path', root + 'rust/Cargo.toml']
execFileSync('cargo', ['test', '--locked', ...manifest], { stdio: 'inherit' })
execFileSync(
  'cargo',
  ['build', '--locked', '--release', '--target', 'wasm32-unknown-unknown', ...manifest],
  { stdio: 'inherit' },
)
const binary = readFileSync(root + 'rust/target/wasm32-unknown-unknown/release/quarkstore_codec.wasm')
const module = new WebAssembly.Module(binary)
if (WebAssembly.Module.imports(module).length) throw Error('Unexpected host imports')
mkdirSync(root + 'dist', { recursive: true })
writeFileSync(root + 'dist/codec.wasm', binary)
const sizes = {}
for (const path of ['index.js', 'worker.js', 'dist/codec.wasm']) {
  const bytes = path.endsWith('wasm')
    ? binary
    : (
        await build({
          entryPoints: [root + path],
          write: false,
          minify: true,
          target: 'es2020',
          format: 'esm',
        })
      ).outputFiles[0].contents
  sizes[path] = { min: bytes.length, gzip: gzipSync(bytes, { level: 9 }).length }
}
mkdirSync('artifacts', { recursive: true })
writeFileSync('artifacts/wasm-sizes.json', JSON.stringify(sizes, null, 2) + '\n')
console.table(sizes)
