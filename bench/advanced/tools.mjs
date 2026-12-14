import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium, firefox, webkit } from '@playwright/test'

export const home = resolve('bench/advanced')
export const fixtures = home + '/node_modules'
export const args = process.argv.slice(2)
const select = (options) => {
  const chosen = Object.keys(options).filter((k) => args.includes(k))
  return chosen.length ? chosen : Object.keys(options)
}
const versions = {
  idb: ['jakearchibald/idb', 'v8.0.4', '654c746bef13f9fe7f5871e03ac58015cebace5a'],
  dexie: ['dexie/Dexie.js', 'v4.4.7', 'da6b2b820f5514dd0ac73d773f7e99d4aeafc0a9'],
}
export const targets = select(versions)
const browsers = { chromium, firefox, webkit }
export const engines = select(browsers)
export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
export const pathFor = (id, baseline) =>
  resolve(
    baseline
      ? 'node_modules/' + id + (id === 'idb' ? '/build/index.js' : '/import-wrapper.mjs')
      : 'packages/' + id + '/dist/index.js',
  )
export function checkout(id) {
  const [repo, tag, commit] = versions[id]
  const cwd = resolve('.cache/advanced/' + id)
  mkdirSync('.cache/advanced', { recursive: true })
  if (!existsSync(cwd))
    execFileSync(
      'git',
      ['clone', '--depth', '1', '--branch', tag, 'https://github.com/' + repo + '.git', cwd],
      { stdio: 'inherit' },
    )
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  if (
    git('rev-parse', 'HEAD') !== commit ||
    git(
      'status',
      '--porcelain',
      '--',
      'test',
      'src',
      'addons/dexie-export-import/test',
      'libs/dexie-react-hooks',
      'samples/vue',
    )
  )
    throw Error('Expected clean ' + repo + ' ' + tag)
  return { cwd, commit, tag }
}
export function save(file, report) {
  mkdirSync('artifacts', { recursive: true })
  writeFileSync('artifacts/' + file + '.json', JSON.stringify(report, null, 2) + '\n')
}
export async function run(name, files, action, persistent = false) {
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost/').pathname
    if (path === '/') {
      res.setHeader('Content-Type', 'text/html')
      return res.end(
        '<!doctype html><title>QuarkStore verification</title><body><div id="qunit"></div><div id="qunit-fixture"></div></body>',
      )
    }
    if (Object.hasOwn(files, path)) {
      res.setHeader('Content-Type', path.endsWith('.wasm') ? 'application/wasm' : 'text/javascript')
      return res.end(files[path])
    }
    res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  // An empty profile path creates a private, temporary on-disk profile.
  const browser = persistent
    ? await browsers[name].launchPersistentContext('')
    : await browsers[name].launch()
  try {
    const page = await browser.newPage()
    page.on('console', (msg) => {
      if (msg.text().startsWith('QS:')) console.log(name, msg.text().slice(0, 200))
    })
    page.on('pageerror', (e) => console.error(name, e.message.slice(0, 240)))
    await page.goto('http://127.0.0.1:' + server.address().port + '/')
    return await action(
      page,
      persistent ? (browser.browser()?.version() ?? 'temporary profile') : browser.version(),
    )
  } finally {
    await browser.close()
    server.close()
  }
}
