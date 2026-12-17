import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync, copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
const pkg = JSON.parse(readFileSync('packages/quarkstore/package.json'))
const temp = mkdtempSync(join(tmpdir(), 'quarkstore-smoke-'))
const npm = (args, cwd = process.cwd()) =>
  execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, stdio: 'inherit' })
mkdirSync('artifacts', { recursive: true })
npm(['pack', './packages/quarkstore', '--pack-destination', 'artifacts', '--silent'])
const archive = pkg.name + '-' + pkg.version + '.tgz'
copyFileSync('artifacts/' + archive, 'site/public/' + archive)
const digest = createHash('sha256')
  .update(readFileSync('artifacts/' + archive))
  .digest('hex')
for (const dir of ['artifacts', 'site/public'])
  writeFileSync(join(dir, archive + '.sha256'), digest + '  ' + archive + '\n')
console.log('SHA-256', digest)
writeFileSync(join(temp, 'package.json'), '{"private":true,"type":"module"}')
npm(
  [
    'install',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    '--offline',
    resolve('artifacts', archive),
  ],
  temp,
)
const code = `
import {createStore} from 'quarkstore-idb'
import localforage from 'quarkstore-idb/compat'
import {createCache} from 'quarkstore-idb/cache'
import {createSyncedStore} from 'quarkstore-idb/sync'
import {instrument} from 'quarkstore-idb/devtools'
const db=createStore()
if(!db.set||!localforage.getItem||!createCache||!createSyncedStore||!instrument)throw Error('ESM')
db.close()
`
writeFileSync(join(temp, 'index.mjs'), code)
writeFileSync(
  join(temp, 'consumer.ts'),
  code +
    `
const theme: Promise<'light'|'dark'|undefined> = createStore<{theme:'light'|'dark'}>().get('theme')
`,
)
writeFileSync(
  join(temp, 'index.cjs'),
  `
for (const [entry,method] of Object.entries({'':'createStore','/cache':'createCache','/compat':'createInstance','/sync':'createSyncedStore','/devtools':'instrument'})){
 if(!require('quarkstore-idb'+entry)[method])throw Error(entry)
}`,
)
for (const args of [
  ['index.mjs'],
  ['index.cjs'],
  [
    resolve('node_modules/typescript/bin/tsc'),
    '--noEmit',
    '--strict',
    '--target',
    'es2020',
    '--module',
    'NodeNext',
    'consumer.ts',
  ],
])
  execFileSync(process.execPath, args, { cwd: temp, stdio: 'inherit' })
console.log('Verified ' + archive + ' as ESM, CommonJS and TypeScript')
