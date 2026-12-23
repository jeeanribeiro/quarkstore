import { build } from 'esbuild'
import { compile } from 'svelte/compiler'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, existsSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { createSyncServer, demoCredentials } from '@quarkstore/sync/server'
const dest = 'site/public/studio',
  source = 'examples/platform'
const apps = {
  vanilla: 'Indexed queries',
  react: 'Kanban',
  team: 'Live team board',
  vue: 'Document library',
  svelte: 'Shared tasks',
  migrate: 'Migration rehearsal',
  conflict: 'Offline conflicts',
}
mkdirSync(dest + '/dist', { recursive: true })
const { metafile } = await build({
  metafile: true,
  entryPoints: [...Object.keys(apps), 'kanban'].map(
    (k) => source + '/' + k + (['react', 'team'].includes(k) ? '.jsx' : '.js'),
  ),
  bundle: true,
  splitting: true,
  format: 'esm',
  minify: true,
  outdir: dest,
  tsconfigRaw: {},
  target: 'es2022',
  conditions: ['browser', 'production'],
  define: {
    'process.env.NODE_ENV': '"production"',
    __VUE_OPTIONS_API__: 'true',
    __VUE_PROD_DEVTOOLS__: 'false',
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: 'false',
  },
  plugins: [
    {
      name: 'svelte',
      setup(build) {
        build.onLoad({ filter: /\.svelte$/ }, ({ path }) => ({
          contents: compile(readFileSync(path, 'utf8'), { filename: path, generate: 'client' }).js.code,
        }))
      },
    },
  ],
})
// Point at the module shared with React, skipping the extra re-export request.
// Preload its dependencies so the browser can fetch the storage graph in parallel.
const outputs = metafile.outputs
const entry = dest + '/kanban.js'
const storage =
  Object.keys(outputs).find((key) => outputs[key].inputs[source + '/kanban.js']?.bytesInOutput) ?? entry
const earlyStorage =
  outputs[entry].imports
    .filter((item) => item.kind === 'import-statement' && item.path !== storage)
    .map((item) => '<link rel=modulepreload href="' + basename(item.path) + '">')
    .join('') +
  '<script type=module data-storage src="' +
  basename(storage) +
  '"></script>'
for (const name of ['worker.js', 'index.js', 'dist/codec.wasm'])
  if (existsSync('packages/wasm/' + name)) copyFileSync('packages/wasm/' + name, dest + '/' + name)
copyFileSync(source + '/style.css', dest + '/style.css')
for (const [name, title] of Object.entries(apps)) {
  const nav = Object.keys(apps)
    .map(
      (k) =>
        '<a href="' +
        k +
        '.html"' +
        (name === k ? ' aria-current="page"' : '') +
        '>' +
        k[0].toUpperCase() +
        k.slice(1) +
        '</a>',
    )
    .join('')
  writeFileSync(
    dest + '/' + name + '.html',
    '<!doctype html><html lang="en"><meta charset=utf-8><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
      title +
      ' · QuarkStore DB</title><link rel=stylesheet href=style.css><main><nav><a href="../db.html"><strong>QuarkStore DB</strong></a>' +
      nav +
      '</nav><h1>' +
      title +
      '</h1><div id=app></div><p role=alert id=error></p><footer>QuarkStore DB / ' +
      name.toUpperCase() +
      ' · IndexedDB</footer></main>' +
      (name === 'react' ? earlyStorage : '') +
      '<script type=module src="' +
      name +
      '.js"></script></html>',
  )
}
if (process.argv.includes('--serve')) {
  mkdirSync('artifacts', { recursive: true })
  const demo = demoCredentials(),
    service = createSyncServer({
      file: process.env.QUARKSTORE_DEMO_DB || 'artifacts/example.sqlite',
      authorize: demo.authorize,
    })
  createServer((req, res) => {
    if (req.headers.host !== '127.0.0.1:4391') {
      res.writeHead(403)
      res.end()
      return
    }
    if (req.url.startsWith('/api/v1?')) return service.handle(req, res)
    let key = req.url.slice(1) || 'vanilla.html'
    if (key === 'db.html') key = 'vanilla.html'
    if (!/^(dist\/)?[\w-]+\.(html|wasm|css|js)$/.test(key) || !existsSync(dest + '/' + key)) {
      res.writeHead(404)
      res.end()
      return
    }
    const type = extname(key)
    res.writeHead(200, {
      'content-type': {
        '.html': 'text/html;charset=utf-8',
        '.wasm': 'application/wasm',
        '.js': 'text/javascript',
        '.css': 'text/css',
      }[type],
      'cache-control': 'no-store',
    })
    const body = readFileSync(dest + '/' + key)
    res.end(
      type === '.html'
        ? body
            .toString()
            .replace(
              '<script type=module',
              '<script>window.demoToken="' + demo.token + '"</script><script type=module',
            )
        : body,
    )
  }).listen(4391, '127.0.0.1', () => console.log('http://127.0.0.1:4391/'))
}
