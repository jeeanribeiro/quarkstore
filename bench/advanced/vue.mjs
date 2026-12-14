// Run the upstream Vue app in a real browser using its own compiler and lockfile.
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFileSync, writeFileSync, cpSync, existsSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { gzipSync } from 'node:zlib'
import { args, checkout, engines, run, save, pathFor, sha } from './tools.mjs'
const { cwd, commit } = checkout('dexie')
const original = resolve(cwd, 'samples/vue')
const root = resolve('.cache/advanced/vue')
mkdirSync(root, { recursive: true })
for (const file of ['src', 'index.html', 'vite.config.js'])
  cpSync(original + '/' + file, root + '/' + file, { recursive: true })
// The sample lists an unused, unavailable vite-plugin-vue@0.0.0.
// Keep the actual compiler (@vitejs/plugin-vue) and dependency versions locked.
const pkg = JSON.parse(readFileSync(original + '/package.json'))
const lock = JSON.parse(readFileSync(original + '/package-lock.json'))
delete pkg.devDependencies['vite-plugin-vue']
delete lock.packages[''].devDependencies['vite-plugin-vue']
delete lock.packages['node_modules/vite-plugin-vue']
delete lock.dependencies['vite-plugin-vue']
const fingerprint = sha(JSON.stringify(lock))
if (!existsSync(root + '/.ready') || readFileSync(root + '/.ready', 'utf8') !== fingerprint) {
  writeFileSync(root + '/package.json', JSON.stringify(pkg))
  writeFileSync(root + '/package-lock.json', JSON.stringify(lock))
  if (!process.env.npm_execpath) throw Error('Start via npm run bench:vue')
  execFileSync(
    process.execPath,
    [
      process.env.npm_execpath,
      'ci',
      '--workspaces=false',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--prefer-offline',
      '--registry=https://registry.npmjs.org',
      '--replace-registry-host=always',
    ],
    { cwd: root, stdio: 'inherit' },
  )
  writeFileSync(root + '/.ready', fingerprint)
}
const { build } = await import(pathToFileURL(root + '/node_modules/vite/dist/node/index.js'))
const legacy = args.includes('--legacy')
const quick = args.includes('--quick')
const repeat = args.includes('--repeat')
if (repeat && (quick || args.includes('--legacy') || !['firefox', 'webkit'].includes(engines.join())))
  throw Error('Use --repeat with the current Dexie baseline and either Firefox or WebKit')
const entries = [
  legacy ? root + '/node_modules/dexie/dist/dexie.mjs' : pathFor('dexie', true),
  pathFor('dexie', false),
]
const count = 120
const rounds = repeat ? 100 : quick ? 2 : 20
const warmups = repeat ? 5 : quick ? 0 : 3
const assets = []
const out = {
  commit,
  app: 'Dexie Vue todo sample',
  reference: legacy ? '3.0.3' : '4.4.7',
  candidate: sha(readFileSync(entries[1])),
  gzip: [],
  engines: {},
}
for (const entry of entries) {
  const { output } = await build({
    root,
    logLevel: 'error',
    resolve: { alias: [{ find: /^dexie$/, replacement: entry.replaceAll('\\', '/') }] },
    build: { write: false, target: 'es2020', minify: 'esbuild' },
  })
  const chunks = output.filter((f) => f.type === 'chunk')
  if (chunks.length !== 1 || !Object.keys(chunks[0].modules).some((p) => resolve(p) === resolve(entry)))
    throw Error('Unexpected Vue build')
  assets.push({
    code: chunks[0].code,
    css: output.find((f) => f.fileName.endsWith('.css'))?.source ?? '',
  })
  out.gzip.push(gzipSync(chunks[0].code, { level: 9 }).length)
}
for (const engine of engines) {
  out.engines[engine] = await run(engine, {}, async (page, version) => {
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.evaluate(async (count) => {
      const req = indexedDB.open('database', 10)
      req.onupgradeneeded = () => {
        const t = req.result.createObjectStore('todos', { keyPath: 'id', autoIncrement: true })
        t.createIndex('done', 'done')
        for (let i = 0; i < count; i++) t.add({ text: 'Task ' + i, done: 0 })
      }
      await new Promise((resolve, reject) => {
        req.onsuccess = () => {
          req.result.close()
          resolve()
        }
        req.onerror = () => reject(req.error)
      })
    }, count)
    let done = false
    let initialOrder
    async function visit(i, checkOnly = false) {
      await page.reload()
      await page.evaluate(({ code, css }) => {
        document.body.innerHTML = '<div id="app"></div>'
        const style = document.createElement('style')
        style.textContent = css
        document.head.append(style)
        const script = document.createElement('script')
        script.type = 'module'
        script.textContent = code
        document.head.append(script)
      }, assets[i])
      await page.waitForFunction((count) => document.querySelectorAll('li').length === count, count, {
        timeout: 10000,
      })
      // The sample sorts two previously unseen tasks with a non-symmetric
      // comparator. Check both providers' initial order before selecting
      // the same explicit order with the app's own button on every visit.
      const initial = await page.locator('li span').allTextContents()
      initialOrder ??= initial
      if (JSON.stringify(initialOrder) !== JSON.stringify(initial))
        throw Error('Different initial task order')
      const times = await page.evaluate(
        async ({ count, done, checkOnly }) => {
          function verify(reverse, expected) {
            const items = [...document.querySelectorAll('li span')]
            if (
              items.length !== count ||
              items.some((span, n) => {
                const index = reverse ? count - 1 - n : n
                return (
                  span.textContent !== 'Task ' + index ||
                  span.classList.contains('done') !== (index === 0 && expected)
                )
              })
            )
              throw Error('Todo order or value mismatch')
          }
          if (document.querySelector('li span').textContent !== 'Task 0')
            await measure(
              'button[aria-label="oldest first"]',
              () => document.querySelector('li span').textContent === 'Task 0',
            )
          verify(false, done)
          if (checkOnly) return
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
          )
          function measure(selector, ready) {
            return new Promise((resolve, reject) => {
              const timer = setTimeout(() => {
                watcher.disconnect()
                reject(Error('No update for ' + selector))
              }, 10000)
              const watcher = new MutationObserver(() => {
                if (!ready()) return
                const elapsed = performance.now() - start
                watcher.disconnect()
                clearTimeout(timer)
                resolve(elapsed)
              })
              watcher.observe(document.querySelector('ul'), {
                subtree: true,
                childList: true,
                attributes: true,
              })
              const control = document.querySelector(selector)
              const start = performance.now()
              control.click()
            })
          }
          const toggle = await measure(
            'li input',
            () => document.querySelector('li span').classList.contains('done') !== done,
          )
          verify(false, !done)
          const sort = await measure(
            'button[aria-label="newest first"]',
            () => document.querySelector('li span').textContent === 'Task ' + (count - 1),
          )
          verify(true, !done)
          return { toggle, sort }
        },
        { count, done, checkOnly },
      )
      if (errors.length) throw Error(errors.join(' '))
      if (!checkOnly) done = !done
      return times
    }
    const samples = []
    for (let r = -warmups; r < rounds; r++) {
      const pair = []
      for (const i of r % 2 ? [1, 0] : [0, 1]) pair[i] = await visit(i)
      if (r >= 0) samples.push(pair)
    }
    await visit(1)
    await visit(0, true)
    const results = {}
    for (const key of ['toggle', 'sort']) {
      const pairs = samples.map((pair) => pair.map((t) => t[key]))
      const pct = (p) =>
        [0, 1].map((i) => pairs.map((t) => t[i]).sort((a, b) => a - b)[Math.ceil(rounds * p) - 1])
      results[key] = {
        p50: pct(0.5),
        p95: pct(0.95),
        wins: pairs.filter(([a, b]) => b < a).length,
        pairs,
      }
    }
    console.log(engine, out.reference, out.gzip, results.toggle.p50, results.sort.p50)
    return { version, count, rounds, warmups, initialOrder, rollback: true, results }
  })
}
save(
  'vue-todo' +
    (legacy ? '-legacy' : '') +
    (engines.length === 3 ? '' : '-' + engines.join('-')) +
    (quick ? '-quick' : repeat ? '-repeat' : ''),
  out,
)
