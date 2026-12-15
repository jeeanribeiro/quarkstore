import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { build } from 'esbuild'

// Keep parser boundaries, transactions, transform callbacks and progress semantics.
// Read ahead at most 256 KiB when the caller asks for very small logical chunks.
function windowedStream(blob) {
  const parser = JsonParser()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let pos = 0
  let start = 0
  let bytes = new Uint8Array(0)
  function buffered(n) {
    if (!Number.isSafeInteger(n) || n < 1) throw new RangeError('Invalid chunk size')
    return start + bytes.length >= Math.min(blob.size, pos + n)
  }
  function next(n) {
    const length = Math.max(n, Math.floor(262144 / n) * n)
    return blob.slice(pos, pos + Math.min(length, blob.size - pos))
  }
  function fill(buf) {
    start = pos
    bytes = new Uint8Array(buf)
    if (pos < blob.size && !bytes.length) throw Error('Unexpected empty blob read')
  }
  function consume(n) {
    const part = bytes.subarray(pos - start, pos - start + n)
    pos += part.length
    const result = parser.write(decoder.decode(part, { stream: pos < blob.size }))
    stream.result = result || {}
    if (pos === blob.size) bytes = new Uint8Array(0)
    return result
  }
  const stream = {
    buffered,
    async pullAsync(n) {
      if (!buffered(n)) {
        const slice = next(n)
        fill(await (slice.arrayBuffer ? slice.arrayBuffer() : readBlobAsync(slice)))
      }
      return consume(n)
    },
    pullSync(n) {
      if (!buffered(n)) fill(readBlobSync(next(n)))
      return consume(n)
    },
    done: () => parser.done(),
    eof: () => pos >= blob.size,
    result: {},
  }
  return stream
}

export async function buildExtension(dest) {
  const dir = 'node_modules/dexie-export-import/dist/'
  const read = (name) => readFileSync(dir + name, 'utf8')
  const input = read('dexie-export-import.mjs')
  if (
    createHash('sha256').update(input).digest('hex') !==
    '3a2c545aa7de7bf0b9fac628ab153cdc95d9a056343fa1e7e32dc9347a27cbc6'
  )
    throw Error('Expected dexie-export-import 4.4.2')
  const js = input
    .replace(
      /function JsonStream\(blob\)[\s\S]*?(?=function JsonParser\()/,
      () => windowedStream.toString().replace('windowedStream', 'JsonStream') + '\n',
    )
    .replaceAll("'FileReaderSync' in self", "'FileReaderSync' in globalThis")
    .replace(
      'if (!readBlobsSynchronously)',
      'if (!readBlobsSynchronously && !jsonStream.buffered?.(CHUNK_SIZE))',
    )
  if (!js.includes('jsonStream.buffered?.') || !js.includes('function consume(n)'))
    throw Error('Missing buffered stream')
  const main = read('dexie-export-import.d.ts')
  const types = ['export', 'json-structure', 'json-stream', 'import']
    .map((id) =>
      id === 'json-stream'
        ? read(id + '.d.ts').split('export declare function')[0]
        : read(id + '.d.ts'),
    )
    .join('\n')
    .replace(/^import .*$/gm, '')
    .replace(/^export declare function Json(Stream|Parser)[\s\S]*?;?\n(?=export|$)/gm, '')
    .replace('export declare const VERSION', 'declare const VERSION')
  for (const format of ['esm', 'cjs']) {
    const esm = format === 'esm'
    const ext = esm ? '.js' : '.cjs'
    const self = './index' + ext
    const portable = await build({
      stdin: {
        contents: readFileSync('packages/dexie/src/portable-blobs.js', 'utf8').replace(
          "'./index.js'",
          "'" + self + "'",
        ),
      },
      format,
      target: 'es2020',
      write: false,
    })
    writeFileSync(dest + '/portable-blobs' + ext, portable.outputFiles[0].text)
    writeFileSync(
      dest + '/portable-blobs.d.' + (esm ? 'ts' : 'cts'),
      "import Dexie from '" +
        self +
        "'\nexport declare function portableBlobs(db: Dexie): void\nexport declare function probeNativeBlobs(factory?: IDBFactory): Promise<boolean>\n",
    )
    const result = await build({
      stdin: { contents: js.replace("from 'dexie'", "from '" + self + "'") },
      format,
      target: 'es2020',
      write: false,
      legalComments: 'inline',
    })
    const header =
      '/*! dexie-export-import 4.4.2 by David Fahlander. Modified by QuarkStore for buffered reads. See NOTICE. */\n'
    writeFileSync(dest + '/export-import' + ext, header + result.outputFiles[0].text)
    writeFileSync(
      dest + '/export-import.d.' + (esm ? 'ts' : 'cts'),
      "import Dexie from '" +
        self +
        "'\n" +
        types +
        '\n' +
        main.slice(main.indexOf('declare module')).replace("'dexie'", "'" + self + "'"),
    )
  }
}
