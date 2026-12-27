import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, renameSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { scoped, metadata, npm } from './packages.mjs'

const examples = {
  idb: {
    check:
      'if (!api.openDB || !api.deleteDB || !api.wrap || !api.unwrap) throw Error("Incomplete idb exports")',
    types: `interface Schema extends api.DBSchema {users:{key:number,value:{name:string},indexes:{byName:string}}}
     async function read(db:api.IDBPDatabase<Schema>){
       const first: {name:string}|undefined = await db.getFromIndex('users','byName','x')
       const tx=db.transaction('users')
       for await(const cursor of tx.store) { const key:number=cursor.key }
       await tx.done
     }`,
  },
  dexie: {
    check:
      'if(typeof api.Dexie!=="function" || api.Dexie!==api.default || typeof api.liveQuery!=="function" || new api.Dexie("smoke").verno!==0) throw Error("Incomplete Dexie exports")',
    types: `class App extends api.Dexie { users!:api.Table<{id:number,name:string},number> }
     const db=new App("notes")
     const rows:Promise<{id:number,name:string}[]>=db.users.where("id").anyOf(1,2).toArray()`,
  },
  core: {
    check: 'if (!api.createStore().close) throw Error("Missing createStore")',
    types:
      'const value: Promise<number | undefined> = api.createStore<{visits: number}>().get("visits")',
  },
  localforage: {
    check:
      'if (!api.getItem || !api.createInstance().setDriver || !api.getSerializer) throw Error("Missing driver")',
    types: `import localForage from "@quarkstore/localforage"
      import type { CompatOptions, Driver, LocalForage, Serializer, Settings } from "@quarkstore/localforage"
      const options: CompatOptions = {existingOnly: true, batching: "atomic"}
      const store: LocalForage = localForage.createInstance(options)
      const settings: Settings = store.config()
      const driver: Promise<Driver> = store.getDriver(store.INDEXEDDB)
      const serializer: Promise<Serializer> = store.getSerializer()
      const websql: "webSQLStorage" = store.WEBSQL
      const supported: boolean = api.supports(settings.name)
      const value: Promise<string | null> = api.createInstance(options).getItem<string>("theme")`,
  },
  'idb-keyval': {
    check:
      'if (!api.get || !api.setMany || !api.update || typeof api.createStore("db", "kv") !== "function") throw Error("Missing functions")',
    types: `const use: api.UseStore = api.createStore("db", "kv")
      const value: Promise<(number | undefined)[]> = api.getMany<number>([1, new Date(), ["a", 2], new Uint8Array(1)], use)
      const updated: Promise<void> = api.update<number>(1, n => (n ?? 0) + 1, use)`,
  },
}

mkdirSync('artifacts', { recursive: true })
for (const id of scoped) {
  const { archive, dir, pkg, filename } = metadata(id)
  const file = resolve('artifacts', archive)
  const staging = mkdtempSync(resolve('artifacts', 'pack-'))
  const [packed] = JSON.parse(
    npm(['pack', './' + dir, '--json', '--ignore-scripts', '--pack-destination', staging]),
  )
  if (packed.filename !== filename || pkg.name !== '@quarkstore/' + id)
    throw Error('Unexpected archive')
  renameSync(join(staging, filename), file)
  rmSync(staging, { recursive: true })
  const files = packed.files.map((f) => f.path)
  for (const required of [
    'LICENSE',
    ...(id === 'idb-keyval' ? ['dist/batch-worker.js'] : []),
    ...(id === 'idb-keyval'
      ? ['store', 'batch', 'compact'].flatMap((name) =>
          ['js', 'cjs', 'd.ts', 'd.cts'].map((ext) => 'dist/' + name + '.' + ext),
        )
      : []),
    ...(id === 'idb' ? ['UPSTREAM-LICENSE', 'dist/umd.js', 'dist/entry.d.ts', 'dist/entry.d.cts'] : []),
    ...(id === 'dexie'
      ? [
          'NOTICE',
          ...['export-import', 'portable-blobs'].flatMap((name) =>
            ['js', 'cjs', 'd.ts', 'd.cts'].map((ext) => 'dist/' + name + '.' + ext),
          ),
          'dist/dist/dexie.min.js',
          'dist/dist/dexie.mjs',
          'dist/dist/dexie.js',
          'dist/dist/dexie.d.ts',
        ]
      : []),
    'README.md',
    'package.json',
    'dist/index.js',
    'dist/index.cjs',
    'dist/index.d.ts',
    'dist/index.d.cts',
  ]) {
    if (!files.includes(required)) throw Error(archive + ' missing ' + required)
  }
  if (
    files.some(
      (path) =>
        !(id === 'idb-keyval' && path === 'dist/batch-worker.js') &&
        !(id === 'idb-keyval' && /^dist\/(batch|store|compact)\.(js|cjs|d\.ts|d\.cts)$/.test(path)) &&
        !(
          id === 'idb' &&
          /^(UPSTREAM-LICENSE|dist\/(umd\.js|(async-iterators|database-extras|entry|util|wrap-idb-value)\.d\.(ts|cts)))$/.test(
            path,
          )
        ) &&
        !(
          id === 'dexie' &&
          /^(NOTICE|dist\/(export-import|portable-blobs)\.(js|cjs|d\.ts|d\.cts)|dist\/dist\/(dexie(\.min)?\.js|dexie\.mjs|dexie\.d\.ts|package\.json))$/.test(
            path,
          )
        ) &&
        !/^(LICENSE|README\.md|package\.json|dist\/(index\.(js|cjs)|(index|engine|store)\.d\.(ts|cts)))$/.test(
          path,
        ),
    )
  )
    throw Error('Unexpected file in ' + archive)
  if (Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies, ...pkg.optionalDependencies }).length)
    throw Error('Unexpected runtime dependency in ' + archive)
  const digest = createHash('sha256').update(readFileSync(file)).digest('hex')
  writeFileSync(file + '.sha256', digest + '  ' + archive + '\n')
  const parent = resolve(tmpdir())
  const temp = mkdtempSync(join(parent, 'quarkstore-consumer-'))
  try {
    writeFileSync(join(temp, 'package.json'), '{"private":true,"type":"module"}')
    npm(['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', file], temp)
    const { check, types } = examples[id]
    const esm = 'import ' + (id === 'localforage' ? 'api' : '* as api') + ' from "' + pkg.name + '"\n'
    const cjs = 'require("' + pkg.name + '")\n'
    writeFileSync(join(temp, 'test.mjs'), esm + check)
    writeFileSync(join(temp, 'test.cjs'), 'const api = ' + cjs + check)
    if (id === 'idb-keyval') {
      for (const [file, load] of [
        ['test.mjs', 'import * as batch from "@quarkstore/idb-keyval/batch"'],
        ['test.cjs', 'const batch = require("@quarkstore/idb-keyval/batch")'],
      ]) {
        const path = join(temp, file)
        writeFileSync(
          path,
          readFileSync(path, 'utf8') +
            '\n' +
            load +
            '\n' +
            load.replaceAll('batch', 'compact') +
            '\nif(!compact.set || !compact.get || !compact.setMany || !compact.getMany || !compact.createStore) throw Error("Missing compact exports")' +
            '\nif (!batch.setManySettled || !batch.getManyDense) throw Error("Missing batch exports")',
        )
      }
    }
    writeFileSync(
      join(temp, 'test.mts'),
      esm +
        types +
        (id === 'idb-keyval'
          ? '\nimport * as compact from "@quarkstore/idb-keyval/compact"\nconst small:Promise<number | undefined>=compact.get<number>(1, use)\nimport { setManySettled } from "@quarkstore/idb-keyval/batch"\nconst settled:Promise<PromiseSettledResult<void>[]>=setManySettled([[1,2]], use)'
          : ''),
    )
    writeFileSync(join(temp, 'test.cts'), 'import api = ' + cjs + types)
    if (id === 'dexie') {
      for (const [ext, head] of [
        ['mts', esm],
        ['cts', 'import api = ' + cjs],
      ]) {
        writeFileSync(
          join(temp, 'test.' + ext),
          head +
            types +
            `
          import { exportDB, importDB, importInto, peakImportFile } from '@quarkstore/dexie/export-import'
          import { portableBlobs } from '@quarkstore/dexie/portable-blobs'
          api.Dexie.addons.push(portableBlobs)
          const file: Promise<Blob> = db.export()
          async function check(blob: Blob) {
            const copy = await api.Dexie.import(blob)
            await importInto(copy,await exportDB(db))
            await db.import(blob)
            await peakImportFile(blob)
          }`,
        )
      }
      writeFileSync(
        join(temp, 'extension.mjs'),
        `
        import {Dexie} from '@quarkstore/dexie'
        import {exportDB} from '@quarkstore/dexie/export-import'
        import {portableBlobs} from '@quarkstore/dexie/portable-blobs'
        if (![Dexie.import,Dexie.prototype.export,exportDB,portableBlobs].every(x=>typeof x==='function')) throw Error('Missing extension')
      `,
      )
      writeFileSync(
        join(temp, 'extension.cjs'),
        `
        const Dexie=require('@quarkstore/dexie')
        const {importDB}=require('@quarkstore/dexie/export-import')
        const {portableBlobs}=require('@quarkstore/dexie/portable-blobs')
        if (![Dexie.import,Dexie.prototype.export,importDB,portableBlobs].every(x=>typeof x==='function')) throw Error('Missing extension')
      `,
      )
      for (const ext of ['mjs', 'cjs'])
        execFileSync(process.execPath, ['extension.' + ext], { cwd: temp, stdio: 'inherit' })
    }
    const compile = (module) => [
      resolve('node_modules/typescript/bin/tsc'),
      '--noEmit',
      '--strict',
      '--target',
      'es2020',
      '--module',
      module,
      'test.mts',
      'test.cts',
    ]
    for (const args of [['test.mjs'], ['test.cjs'], compile('NodeNext'), compile('Node16')])
      execFileSync(process.execPath, args, { cwd: temp, stdio: 'inherit' })
    console.log('Verified', archive, 'offline as ESM, CommonJS and TypeScript', digest)
  } finally {
    if (dirname(temp) === parent) rmSync(temp, { recursive: true, force: true })
  }
}
