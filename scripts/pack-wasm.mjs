import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { metadata, npm } from './packages.mjs'
import { sha } from '../bench/advanced/tools.mjs'

const { archive, dir } = metadata('wasm')
mkdirSync('artifacts', { recursive: true })
const [result] = JSON.parse(
  npm(['pack', './' + dir, '--json', '--ignore-scripts', '--pack-destination', 'artifacts']),
)
assert.equal(result.filename, archive)
assert.deepEqual(
  result.files.map((f) => f.path).sort(),
  [
    'LICENSE',
    'LZ4-LICENSE',
    'README.md',
    'dist/codec.wasm',
    'index.js',
    'index.d.ts',
    'package.json',
    'worker.js',
    'frames.js',
    'frames.d.ts',
  ].sort(),
)
assert.doesNotMatch(
  readFileSync(dir + '/dist/codec.wasm', 'latin1'),
  /[A-Z]:\\Users\\|\/(?:home|Users|root)\//i,
  'The codec contains the path of a home folder. Run npm run wasm:build again',
)
const file = resolve('artifacts', archive)
const digest = sha(readFileSync(file))
writeFileSync(file + '.sha256', digest + '  ' + archive + '\n')
const consumer = mkdtempSync(join(tmpdir(), 'quarkstore-wasm-'))
try {
  writeFileSync(join(consumer, 'package.json'), '{"private":true,"type":"module"}')
  npm(['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', file], consumer)
  writeFileSync(
    join(consumer, 'test.mjs'),
    `
    import {createCodec} from '@quarkstore/wasm'
    import {createRequire} from 'node:module'
    import {readFileSync} from 'node:fs'
    import {fileURLToPath} from 'node:url'
    import assert from 'node:assert/strict'
    const require = createRequire(import.meta.url)
    for (const entry of ['@quarkstore/wasm', '@quarkstore/wasm/frames'])
      assert.equal(require(entry), await import(entry), entry)
    const bytes=readFileSync(fileURLToPath(import.meta.resolve('@quarkstore/wasm/codec.wasm')))
    const api=await createCodec(bytes)
    const other=await createCodec(await WebAssembly.compile(bytes))
    const text='\\ufeff雪🦀'.repeat(10000)
    assert.equal(other.decodeText(api.encodeText(text)),text)
    const native=new Uint8Array(16*1024*1024)
    assert.deepEqual(other.decode(api.encode(native)),native)
    assert.throws(()=>api.encode(new Uint8Array(native.length+1)),RangeError)
    assert.throws(()=>api.encodeText('\\ud800'),TypeError)
    assert.throws(()=>api.decodeText(api.encode(Uint8Array.of(255))),TypeError)
    for (const size of [0,1,2,511,512,513,10000,65536,65537]) {
      const data=Uint8Array.from({length:size},(_,i)=>i%23)
      const frame=api.encode(data)
      assert.deepEqual(api.decode(frame),data)
      assert.throws(()=>api.decode(frame.subarray(0,frame.length-1)))
      for(const offset of [0,2,3,4,8]){
        const bad=frame.slice()
        bad[offset]^=128
        assert.throws(()=>api.decode(bad))
      }
    }
  `,
  )
  writeFileSync(
    join(consumer, 'test.mts'),
    `
    import {createCodec,createWorkerCodec} from '@quarkstore/wasm'
    const api=await createCodec()
    const bytes:Uint8Array=api.encodeText('ok')
    const result:Promise<string>=createWorkerCodec().decodeText(bytes,{transfer:true})
  `,
  )
  for (const args of [
    ['test.mjs'],
    [
      resolve('node_modules/typescript/bin/tsc'),
      '--noEmit',
      '--strict',
      '--target',
      'es2020',
      '--module',
      'nodenext',
      'test.mts',
    ],
  ])
    execFileSync(process.execPath, args, { cwd: consumer, stdio: 'inherit' })
  console.log(archive, digest)
} finally {
  rmSync(consumer, { recursive: true, force: true })
}
