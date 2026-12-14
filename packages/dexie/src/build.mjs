import { minify } from 'terser'
import { build } from 'esbuild'
import { createHash } from 'node:crypto'
import { readFileSync, mkdirSync, writeFileSync, copyFileSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { buildExtension } from './export-import.mjs'
import { optimize } from './optimize.mjs'

export async function dexieBuild() {
  const dest = 'packages/dexie/dist'
  const input = 'node_modules/dexie/dist/'
  // The pinned npm source map carries the upstream implementation, including
  // the Safari fix. Rebuild from those sources without an extra network fetch.
  const bytes = readFileSync(input + 'dexie.mjs.map')
  if (
    createHash('sha256').update(bytes).digest('hex') !==
    '8f562638b841804bf00aa98e5bedfe5e1d8b4fd17894a3282d101e52f2c78dfb'
  )
    throw Error('Expected Dexie 4.4.7 source map')
  const { sources, sourcesContent } = JSON.parse(bytes)
  const dir = resolve('.cache/dexie-4.4.7-source')
  function write(relative, text) {
    const file = resolve(dir, relative)
    if (!file.startsWith(dir + sep)) throw Error('Unexpected input')
    mkdirSync(resolve(file, '..'), { recursive: true })
    writeFileSync(file, text)
  }
  for (const [i, path] of sources.entries()) {
    if (path.startsWith('../src/')) {
      const local = path.slice(7)
      write(local, optimize(local, sourcesContent[i]))
    } else if (path.endsWith('/safari-14-idb-fix/dist/index.js')) write('safari.js', sourcesContent[i])
  }
  // Rollup omits re-export files and the inlined enum from the source map.
  for (const [name, files] of Object.entries({
    'classes/collection': ['collection', 'collection-constructor'],
    'classes/dexie': ['dexie'],
    'classes/table': ['table', 'table-constructor'],
    'classes/transaction': ['transaction', 'transaction-constructor'],
    errors: ['errors'],
    'functions/propmods': ['add', 'remove', 'replace-prefix'],
    'live-query': ['live-query'],
  }))
    write(name + '/index.ts', files.map((file) => "export * from './" + file + "'").join('\n'))
  write(
    'public/types/dbcore.ts',
    'export const enum DBCoreRangeType { Equal=1, Range=2, Any=3, Never=4 }',
  )
  const notice =
    '/*! Modified Dexie 4.4.7 by David Fahlander, Apache-2.0. QuarkStore modern build and primary key read optimizations. See LICENSE and NOTICE. */'
  const named =
    'Dexie,liveQuery,mergeRanges,rangesOverlap,RangeSet,cmp,Entity,PropModification,replacePrefix,add,remove,DEFAULT_MAX_CONNECTIONS'
  const bundled = await build({
    stdin: {
      contents:
        'import {' +
        named +
        "} from './index'; QuarkDexie=Object.assign(Dexie,{default:Dexie," +
        named +
        '})',
      resolveDir: dir,
      loader: 'ts',
    },
    alias: { 'safari-14-idb-fix': resolve(dir, 'safari.js') },
    tsconfigRaw: { compilerOptions: { useDefineForClassFields: false } },

    target: 'es2020',
    format: 'iife',
    bundle: true,
    write: false,
    legalComments: 'none',
  })
  const { code: body } = await minify('var QuarkDexie;' + bundled.outputFiles[0].text, {
    ecma: 2020,
    // Older Vue builds with reactivity transform enabled also compile linked
    // workspace packages. These identifiers are reserved as Vue macros.
    mangle: { reserved: ['$', '$$'] },
    compress: { passes: 3 },
    format: { comments: false },
  })
  const init =
    `
function createDexie(){
 'use strict';
 ` +
    body +
    `
 return QuarkDexie;
}
const key=Symbol.for('@quarkstore/dexie/${JSON.parse(readFileSync('packages/dexie/package.json', 'utf8')).version}')
const Dexie=globalThis[key]||(globalThis[key]=createDexie())
`
  mkdirSync(dest + '/dist', { recursive: true })
  await buildExtension(dest)
  const writeDist = (name, code) => writeFileSync(dest + '/' + name, notice + '\n' + code + '\n')
  const exports = `
const {liveQuery,mergeRanges,rangesOverlap,RangeSet,cmp,Entity,PropModification,replacePrefix,add,remove,DexieYProvider}=Dexie
export {Dexie,liveQuery,mergeRanges,rangesOverlap,RangeSet,cmp,Entity,PropModification,replacePrefix,add,remove,DexieYProvider}
export default Dexie`
  writeDist('index.js', init + exports)
  writeDist('index.cjs', init + 'module.exports=Dexie')
  writeDist(
    'dist/dexie.mjs',
    "export * from '../index.js';export {default} from '../index.js';export const DEFAULT_MAX_CONNECTIONS=1000",
  )
  const umd =
    `(function(root,create){
 if(typeof module!=='undefined' && module.exports) module.exports=create()
 else if(typeof define==='function' && define.amd)define([],create)
 else root.Dexie=create()
})(globalThis,function(){'use strict';` +
    init +
    ';return Dexie})'
  writeDist('dist/dexie.js', umd)
  writeFileSync(dest + '/dist/package.json', '{"type":"commonjs"}\n')
  const min = await build({ stdin: { contents: umd }, minify: true, write: false, target: 'es2020' })
  writeDist('dist/dexie.min.js', min.outputFiles[0].text)
  for (const name of ['index.d.ts', 'index.d.cts', 'dist/dexie.d.ts'])
    copyFileSync(input + 'dexie.d.ts', dest + '/' + name)
}
