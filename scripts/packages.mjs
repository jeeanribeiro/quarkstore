import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

export const databases = ['idb', 'dexie']
export const scoped = ['core', 'localforage', 'idb-keyval', ...databases]
export function metadata(id) {
  const dir = 'packages/' + id
  const pkg = JSON.parse(readFileSync(dir + '/package.json', 'utf8'))
  const filename = pkg.name.replace(/^@/, '').replace('/', '-') + '-' + pkg.version + '.tgz'
  // npm normalizes @quarkstore/idb and quarkstore-idb to the same filename.
  const archive = id === 'idb' ? 'scoped-' + filename : filename
  return { dir, pkg, archive, filename }
}

export function npm(args, cwd = process.cwd()) {
  return execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
}
export const platform = ['db', 'reactive', 'react', 'vue', 'svelte', 'sync', 'devtools', 'tanstack-db']
