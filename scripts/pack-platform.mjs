import { platform, metadata, npm } from './packages.mjs'
import { writeFileSync, readFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
mkdirSync('artifacts', { recursive: true })
const entries = []
const archives = platform.map((name) => {
  const { dir, pkg, archive } = metadata(name)
  for (const [path, target] of Object.entries(pkg.exports))
    if (target.import) entries.push(pkg.name + path.slice(1))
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
      'react@18',
      'react-dom@18',
      '@types/react@18',
      'jsdom@26',
      'svelte@5',
      'vue@3',
      '@tanstack/db@^1.0.0-rc.1.8',
    ],
    cwd,
  )
  const smoke = `import 'fake-indexeddb/auto'
  import assert from 'node:assert/strict'
  import { createRequire } from 'node:module'
  import { database, table } from '@quarkstore/db'
  import { live } from '@quarkstore/reactive'
  import '@quarkstore/db/migrate'
  import '@quarkstore/react'
  import '@quarkstore/vue'
  import '@quarkstore/svelte'
  import '@quarkstore/devtools'
  import '@quarkstore/tanstack-db'
  import '@quarkstore/sync'
  import '@quarkstore/sync/server'
  import '@quarkstore/sync/postgres'
  const require = createRequire(import.meta.url)
  for (const entry of ${JSON.stringify(entries)})
    assert.equal(require(entry), await import(entry), entry)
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
  writeFileSync(
    join(cwd, 'hydrate.js'),
    `
    import 'fake-indexeddb/auto'
    import { JSDOM } from 'jsdom'
    import { createElement, StrictMode } from 'react'
    import { renderToString } from 'react-dom/server'
    import { database, table } from '@quarkstore/db'
    import { useQuery } from '@quarkstore/react'
    import assert from 'node:assert/strict'
    const db=database('react18',{version:1,tables:{tasks:table().primaryKey('id')}})
    const App=()=>{const result=useQuery(db.tasks.limit(5));return createElement('p',null,result.loading?'Waiting':result.data.length)}
    const tree=createElement(StrictMode,null,createElement(App))
    const dom=new JSDOM('<main>'+renderToString(tree)+'</main>')
    globalThis.window=dom.window
    globalThis.document=dom.window.document
    const container=document.querySelector('main')
    assert.equal(container.textContent,'Waiting')
    await db.tasks.put({id:1})
    const {hydrateRoot}=await import('react-dom/client')
    const root=hydrateRoot(container,tree)
    for(let i=0;i<100&&container.textContent==='Waiting';i++)await new Promise(resolve=>setTimeout(resolve,20))
    assert.equal(container.textContent,'1')
    root.unmount()
    db.close()
    dom.window.close()
    console.log('React 18 SSR, hydration and unmount passed')
  `,
  )
  execFileSync(process.execPath, ['hydrate.js'], { cwd, stdio: 'inherit', timeout: 30000 })
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
