import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { build } from 'esbuild'
const root = 'packages/wasm/'
const manifest = ['--manifest-path', root + 'rust/Cargo.toml']
// Panic messages contain the source path of each dependency. Keep the home folder out of them.
// The encoded variable accepts paths with spaces.
const cargo = process.env.CARGO_HOME || join(homedir(), '.cargo')
const environment = (...flags) => ({
  ...process.env,
  CARGO_ENCODED_RUSTFLAGS: [
    ...(process.env.RUSTFLAGS ?? '').split(' ').filter(Boolean),
    `--remap-path-prefix=${cargo}=cargo`,
    ...flags,
  ].join('\x1f'),
})
execFileSync('cargo', ['test', '--locked', ...manifest], { stdio: 'inherit' })
execFileSync(
  'cargo',
  ['build', '--locked', '--release', '--target', 'wasm32-unknown-unknown', ...manifest],
  { stdio: 'inherit', env: environment() },
)
const raw = readFileSync(root + 'rust/target/wasm32-unknown-unknown/release/quarkstore_codec.wasm')
// Optimize the release artifact only. The npm module is build-only.
const flags = [
  '--converge',
  '--enable-bulk-memory',
  '--enable-sign-ext',
  '--enable-nontrapping-float-to-int',
]
mkdirSync('artifacts/wasm', { recursive: true })
const optimize = (name, bytes, level, simd = false) => {
  const file = 'artifacts/wasm/' + name + '.wasm'
  writeFileSync(file, bytes)
  if (level)
    execFileSync(process.execPath, [
      'node_modules/binaryen/bin/wasm-opt',
      file,
      '-o',
      file,
      '-' + level,
      ...flags,
      ...(simd ? ['--enable-simd'] : []),
    ])
  return readFileSync(file)
}
const binary = optimize('Oz', raw, 'Oz')
if (process.argv.includes('--variants')) {
  optimize('scalar', raw)
  for (const level of ['O3', 'Os']) optimize(level, raw, level)
  execFileSync(
    'cargo',
    [
      'build',
      '--release',
      '--locked',
      '--target',
      'wasm32-unknown-unknown',
      '--target-dir',
      'artifacts/wasm/simd',
      ...manifest,
    ],
    {
      stdio: 'inherit',
      env: environment('-C', 'target-feature=+simd128'),
    },
  )
  optimize(
    'simd',
    readFileSync('artifacts/wasm/simd/wasm32-unknown-unknown/release/quarkstore_codec.wasm'),
    'Oz',
    true,
  )
}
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
  sizes[path] = {
    min: bytes.length,
    gzip: gzipSync(bytes, { level: 9 }).length,
    brotli: brotliCompressSync(bytes).length,
  }
}
mkdirSync('artifacts', { recursive: true })
writeFileSync('artifacts/wasm-sizes.json', JSON.stringify(sizes, null, 2) + '\n')
console.table(sizes)
