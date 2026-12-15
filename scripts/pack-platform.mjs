import { platform, metadata, npm } from './packages.mjs'
import { writeFileSync, readFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
mkdirSync('artifacts', { recursive: true })
const archives = platform.map((name) => {
  const { dir, pkg, archive } = metadata(name)
  const [info] = JSON.parse(
    npm(['pack', './' + dir, '--json', '--ignore-scripts', '--pack-destination', 'artifacts']),
  )
  const files = new Set(info.files.map((f) => f.path))
  for (const file of [
    'LICENSE',
    'README.md',
    ...Object.values(pkg.exports).flatMap((x) => (typeof x === 'string' ? [x] : Object.values(x))),
  ])
    assert(files.has(file.replace(/^\.\//, '')), file)
  const path = resolve('artifacts', archive)
  const hash = createHash('sha256').update(readFileSync(path)).digest('hex')
  writeFileSync(path + '.sha256', hash + '  ' + archive + '\n')
  console.log(hash, archive)
  return path
})
const cwd = mkdtempSync(join(tmpdir(), 'quarkstore-platform-'))
try {
  writeFileSync(join(cwd, 'package.json'), '{"private":true,"type":"module"}')
  npm(
    [
      'install',
      '--prefer-offline',
      '--no-audit',
      '--no-fund',
      '--ignore-scripts',
      ...archives,
      'fake-indexeddb',
      '@types/node@22',
      'react@19',
      '@types/react@19',
      'svelte@5',
      'vue@3',
    ],
    cwd,
  )
  const smoke = `import 'fake-indexeddb/auto'
  import { database, table } from '@quarkstore/db'
  import { live } from '@quarkstore/reactive'
  import '@quarkstore/db/migrate'
  import '@quarkstore/react'
  import '@quarkstore/vue'
  import '@quarkstore/svelte'
  import '@quarkstore/devtools'
  import '@quarkstore/sync'
  import '@quarkstore/sync/server'
  const db=database('packed',{version:1,tables:{items:table<{id:number}>().primaryKey('id')}})
  await db.items.put({id:1})
  if ((await db.items.get(1))?.id!==1) throw Error('packed DB failed')
  live(db.items.limit(1)).subscribe({next(){}}).unsubscribe()
  db.close()`
  writeFileSync(join(cwd, 'smoke.ts'), smoke)
  execFileSync(
    process.execPath,
    [
      resolve('node_modules/typescript/bin/tsc'),
      '--module',
      'nodenext',
      '--target',
      'es2022',
      '--strict',
      'smoke.ts',
    ],
    { cwd, stdio: 'inherit' },
  )
  execFileSync(process.execPath, ['smoke.js'], { cwd, stdio: 'inherit' })
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
