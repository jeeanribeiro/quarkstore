// Build and execute every non-empty selection of the five compact exports.
// Test exactly the ES modules that are weighed, including provider interchange.
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { chromium, firefox, webkit } from 'playwright'

const names = ['get', 'set', 'getMany', 'setMany', 'createStore']
const sources = {
  stock: 'idb-keyval',
  compact: '@quarkstore/idb-keyval/compact',
  main: '@quarkstore/idb-keyval',
}
const files = new Map()
const report = { target: 'es2020', gzipLevel: 9, names, sources, selections: [], engines: {} }
for (let mask = 1; mask < 32; mask++) {
  const pick = names.filter((_, i) => mask & (1 << i))
  const sizes = {}
  for (const [id, pkg] of Object.entries(sources)) {
    const bundle = await build({
      stdin: {
        contents: 'export {' + pick.join(',') + '} from "' + pkg + '"',
        resolveDir: process.cwd(),
      },
      bundle: true,
      write: false,
      minify: true,
      target: report.target,
      legalComments: 'none',
      format: 'esm',
    })
    const code = bundle.outputFiles[0].contents
    sizes[id] = {
      min: code.length,
      gzip: gzipSync(code, { level: report.gzipLevel }).length,
      sha256: createHash('sha256').update(code).digest('hex'),
    }
    files.set('/' + id + '-' + mask + '.js', Buffer.from(code))
  }
  if (sizes.compact.min >= sizes.stock.min || sizes.compact.gzip > sizes.stock.gzip + 4)
    throw Error('Compact size regression for ' + pick.join(', '))
  report.selections.push({ mask, pick, sizes })
}
mkdirSync('artifacts', { recursive: true })
const save = () =>
  writeFileSync('artifacts/keyval-partials.json', JSON.stringify(report, null, 2) + '\n')
save()

async function exercise() {
  const stock = await import(location.origin + '/stock-31.js')
  const small = await import(location.origin + '/compact-31.js')
  const names = ['get', 'set', 'getMany', 'setMany', 'createStore']
  const passed = []
  const local = small.createStore('shared', 'records')
  const external = stock.createStore('shared', 'records')
  for (let mask = 1; mask < 32; mask++) {
    const expected = names
      .filter((_, i) => mask & (1 << i))
      .sort()
      .join()
    for (const label of ['stock', 'compact', 'main']) {
      const module = await import(location.origin + '/' + label + '-' + mask + '.js')
      function check(ok, context) {
        if (!ok) throw Error(label + ' ' + mask + ' ' + context)
      }
      check(Object.keys(module).sort().join() === expected, 'unexpected exports')
      const prefix = label + '-' + mask
      // Each chosen function is called. The reference supplies missing operations.
      // Reuse a provider owned by the other side in the custom-store pass.
      const use = label === 'stock' ? local : external
      for (const provider of [undefined, use]) {
        const methods = { ...stock, ...module }
        const key = [prefix, new Date(12), 3]
        const bytes = new Uint8Array([4, 7, 0])
        await methods.set(key, { id: prefix, bytes }, provider)
        const old = await stock.get(key, provider)
        check(old.id === prefix && old.bytes.join() === '4,7,0', 'original read')
        await stock.set(key, { id: prefix + '-stock' }, provider)
        check((await methods.get(key, provider)).id === prefix + '-stock', 'read after rollback')
        await methods.setMany(
          [
            [4, { a: 1 }],
            ['4', 'text'],
            [bytes, false],
            [4, { a: 2 }],
          ],
          provider,
        )
        const rows = await methods.getMany([bytes, 4, '4', 4, 'missing'], provider)
        check(
          rows.length === 5 &&
            rows[0] === false &&
            rows[1].a === 2 &&
            rows[2] === 'text' &&
            rows[1] !== rows[3] &&
            rows[4] === undefined,
          'mixed keys and duplicate clones',
        )
        check((await stock.get(4, provider)).a === 2, 'batch persistence')
        const failure = await methods.set(NaN, 3, provider).then(
          () => '',
          (e) => e.name,
        )
        check(failure === 'DataError', 'invalid key')
        if (label !== 'stock' && module.setMany) {
          const bad = await module
            .setMany(
              [
                [4, { a: 3 }],
                ['bad', () => {}],
              ],
              provider,
            )
            .then(
              () => '',
              (e) => e.name,
            )
          check(
            bad === 'DataCloneError' && (await stock.get(4, provider)).a === 2,
            'late clone error rollback',
          )
        }
      }
      if (module.createStore) {
        const own = module.createStore('shared', 'records')
        await stock.set(prefix, mask, own)
        check((await small.get(prefix, use)) === mask, 'cross-provider read')
        await small.set(prefix, mask + 1, use)
        check((await stock.get(prefix, own)) === mask + 1, 'cross-provider write')
      }
    }
    passed.push(mask)
  }
  return passed
}
files.set(
  '/worker.js',
  '(' +
    exercise.toString() +
    ')().then(passed=>postMessage({passed}),e=>postMessage({error:String(e)}))',
)
const server = createServer((req, res) => {
  if (req.url === '/') {
    res.setHeader('Content-Type', 'text/html')
    return res.end('<!doctype html><title>Key-value subsets</title>')
  }
  if (!files.has(req.url)) return res.writeHead(404).end()
  res.setHeader('Content-Type', 'text/javascript')
  res.end(files.get(req.url))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
try {
  for (const name of [
    'chromium',
    'firefox',
    'webkit',
    ...(process.argv.includes('--installed') ? ['chrome', 'msedge'] : []),
  ]) {
    const type = { chromium, firefox, webkit }[name]
    const browser = type ? await type.launch() : await chromium.launch({ channel: name })
    try {
      const page = await browser.newPage()
      await page.goto('http://127.0.0.1:' + server.address().port + '/')
      const windowMasks = await page.evaluate(exercise)
      const workerMasks = await page.evaluate(
        () =>
          new Promise((resolve, reject) => {
            const worker = new Worker('/worker.js', { type: 'module' })
            const timeout = setTimeout(() => {
              worker.terminate()
              reject(Error('Worker timeout'))
            }, 180000)
            worker.onerror = (e) => {
              clearTimeout(timeout)
              reject(Error(e.message))
            }
            worker.onmessage = ({ data }) => {
              clearTimeout(timeout)
              worker.terminate()
              if (data.error) reject(Error(data.error))
              else resolve(data.passed)
            }
          }),
      )
      if (windowMasks.length !== 31 || workerMasks.length !== 31)
        throw Error('Incomplete selection coverage')
      report.engines[name] = { version: browser.version(), windowMasks, workerMasks }
      save()
      console.log(name, '31 window + 31 worker selections passed for all three providers')
    } finally {
      await browser.close()
    }
  }
} finally {
  server.close()
}
