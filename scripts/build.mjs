import { build } from 'esbuild'
import { gzipSync, brotliCompressSync } from 'node:zlib'
import { mkdirSync, writeFileSync, readdirSync, readFileSync, copyFileSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const base = 'packages/quarkstore',
  src = base + '/src',
  dist = base + '/dist'
mkdirSync(dist, { recursive: true })
mkdirSync('site/data', { recursive: true })
mkdirSync('site/public', { recursive: true })
const vendors = [
  'localforage',
  'localforage-getitems',
  'localforage-setitems',
  'lie',
  'immediate',
  'dexie',
  'idb-keyval',
  'vitepress',
  'vue',
  '@fontsource-variable/manrope',
  '@fontsource-variable/jetbrains-mono',
]
const notices = vendors.map((name) => {
  const dir = 'node_modules/' + name + '/'
  const license = readdirSync(dir).find((x) => /^licen[cs]e/i.test(x))
  return name + '\n\n' + readFileSync(dir + license, 'utf8')
})
writeFileSync('site/public/third-party.txt', notices.join('\n\n-----\n\n'))
const entries = readdirSync(src)
  .filter((f) => f.endsWith('.ts'))
  .map((f) => src + '/' + f)
const opts = { target: 'es2020', legalComments: 'none' }
for (const format of ['esm', 'cjs']) {
  const ext = format === 'esm' ? '.js' : '.cjs'
  const out = await build({
    ...opts,
    entryPoints: entries,
    format,
    outdir: dist,
    outExtension: { '.js': ext },
    write: false,
  })
  for (const file of out.outputFiles)
    writeFileSync(file.path, format === 'esm' ? file.text : file.text.replaceAll('.js")', '.cjs")'))
}
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', base], { stdio: 'inherit' })
copyFileSync('LICENSE', base + '/LICENSE')
// Keep the standalone archive reproducible when only the platform packages change.
const { version } = JSON.parse(readFileSync(base + '/package.json', 'utf8'))
const history = readFileSync('CHANGELOG.md', 'utf8')
const heading = history.indexOf('## ' + version + ' · ')
if (heading < 0) throw Error('Missing changelog entry for quarkstore-idb ' + version)
writeFileSync(base + '/CHANGELOG.md', '# Changelog\n\n' + history.slice(heading))
const sizes = {}
for (const name of [
  'index',
  'compat',
  'cache',
  'sync',
  'devtools',
  'core+compat',
  'idb-keyval',
  'localforage',
  'dexie',
]) {
  const entry = './' + src + '/' + name + '.ts',
    local = entries.includes(entry.slice(2))
  const prod = { ...opts, bundle: true, minify: true }
  if (local) {
    await build({
      ...prod,
      entryPoints: [entry],
      format: 'iife',
      globalName: 'QuarkStore' + (name === 'index' ? '' : name[0].toUpperCase() + name.slice(1)),
      outfile: dist + '/quarkstore' + (name === 'index' ? '' : '.' + name) + '.global.js',
    })
  }
  const contents =
    name === 'core+compat'
      ? 'export * from "./' +
        src +
        '/index.ts";export * from "./' +
        src +
        '/compat.ts";export {default} from "./' +
        src +
        '/compat.ts"'
      : 'import * as lib from "' + (local ? entry : name) + '";export {lib}'
  const res = await build({
    ...prod,
    stdin: { contents, resolveDir: process.cwd() },
    format: 'esm',
    write: false,
  })
  const bytes = res.outputFiles[0].contents
  sizes[name] = {
    min: bytes.length,
    gzip: gzipSync(bytes, { level: 9 }).length,
    br: brotliCompressSync(bytes).length,
  }
}
writeFileSync('site/data/sizes.json', JSON.stringify(sizes, null, 2) + '\n')
console.table(sizes)
if (sizes.index.gzip > 3000 || sizes['core+compat'].gzip > 6000) throw Error('Size budget exceeded')
if (existsSync('bench/runner.js'))
  await build({
    ...opts,
    entryPoints: ['bench/runner.js'],
    format: 'iife',
    bundle: true,
    minify: true,
    globalName: 'QuarkBench',
    outfile: 'site/public/bench.js',
    legalComments: 'eof',
  })
