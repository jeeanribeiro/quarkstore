import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

export const databases = ['idb', 'dexie']
export const scoped = ['core', 'localforage', 'idb-keyval', ...databases]
export function metadata(id) {
  const dir = 'packages/' + id
  const pkg = JSON.parse(readFileSync(dir + '/package.json', 'utf8'))
  const archive = pkg.name.replace(/^@/, '').replace('/', '-') + '-' + pkg.version + '.tgz'
  return { dir, pkg, archive }
}

export function npm(args, cwd = process.cwd()) {
  return execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
}
export const platform = ['db', 'reactive', 'react', 'vue', 'svelte', 'sync', 'devtools']
