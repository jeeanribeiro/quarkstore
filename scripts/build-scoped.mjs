import { build } from 'esbuild'
import { minify } from 'terser'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import ts from 'typescript'
import { metadata } from './packages.mjs'

// Core shares source with RC4. The migration packages implement their own driver contracts.
// Bundle them separately so each tarball works without its siblings.
const specs = {
  core: { source: 'quarkstore', entry: 'index', types: ['engine', 'store'], limit: 3000 },
  localforage: { source: 'localforage', entry: 'index', types: [], limit: 6000 },
  'idb-keyval': { source: 'idb-keyval', entry: 'index', types: ['store', 'batch', 'compact'] },
}

for (const id of ['idb-keyval', 'localforage'])
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'packages/' + id], {
    stdio: 'inherit',
  })

// require('@quarkstore/localforage') returns the instance itself. A constant cannot export types,
// so they live in a namespace of the same name. It repeats the declarations, because a CommonJS
// file cannot import those of the ES module, and it leaves out what only the ES module exports.
function instanceTypes(source) {
  const { statements } = ts.createSourceFile('index.d.ts', source, ts.ScriptTarget.ES2020, true)
  const signatures = new Map(
    statements
      .filter(ts.isFunctionDeclaration)
      .map(({ name, parameters, type }) => [
        name.text,
        `(${parameters.map((p) => p.getText()).join(', ')}) => ${type.getText()}`,
      ]),
  )
  const types = statements.flatMap((node) => {
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return node.getText()
    if (!ts.isClassDeclaration(node)) return []
    const members = node.members
      .filter(
        (m) =>
          !ts.isConstructorDeclaration(m) &&
          !m.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.PrivateKeyword),
      )
      .map((m) => {
        const text = m.getText().replace(/typeof (\w+)/, (_, name) => signatures.get(name))
        return ts.isPropertyDeclaration(m) ? text.replace(' = ', ': ') : text
      })
    return `export interface ${node.name.text} {\n    ${members.join('\n    ')}\n}`
  })
  return `declare namespace localForage {
${types.join('\n').replace(/^/gm, '    ')}
}
declare const localForage: localForage.LocalForage;
export = localForage;
`
}

const sizes = {}
for (const id of Object.keys(specs)) {
  const { dir, pkg } = metadata(id)
  const { source, entry, types, limit } = specs[id]
  const root = 'packages/' + source
  const out = dir + '/dist/'
  mkdirSync(out, { recursive: true })
  copyFileSync('LICENSE', dir + '/LICENSE')
  for (const format of ['esm', 'cjs']) {
    const commonJS = format === 'cjs'
    const direct = id === 'localforage' && commonJS
    const ext = commonJS ? '.cjs' : '.js'
    if (id === 'idb-keyval') {
      // Both public entry points must see the same private ownership registry.
      for (const file of [entry, ...types]) {
        const path = root + '/src/' + file + '.ts'
        await build({
          stdin: {
            contents: readFileSync(path, 'utf8').replaceAll(".js'", ext + "'"),
            loader: 'ts',
            sourcefile: path,
          },
          format,
          minifySyntax: true,
          target: 'es2020',
          outfile: out + file + ext,
        })
      }
    } else
      await build({
        format,
        entryPoints: [root + '/src/' + entry + '.ts'],
        target: 'es2020',
        bundle: true,
        outfile: out + 'index' + ext,
        // require('localforage') returns the instance directly.
        footer: direct ? { js: 'module.exports = module.exports.default' } : undefined,
      })
    if (!commonJS && id !== 'idb-keyval') {
      const path = out + 'index.js'
      const { code } = await minify(readFileSync(path, 'utf8'), {
        module: true,
        ecma: 2020,
        compress: { passes: 3 },
        mangle: false,
        format: { beautify: true },
      })
      writeFileSync(path, code + '\n')
    }
    for (const name of [entry, ...types]) {
      const type = readFileSync(root + '/dist/' + name + '.d.ts', 'utf8')
      const file = out + (name === entry ? 'index' : name) + (commonJS ? '.d.cts' : '.d.ts')
      if (direct) {
        if (name === entry) writeFileSync(file, instanceTypes(type))
      } else if (commonJS || root !== dir) {
        writeFileSync(file, commonJS ? type.replaceAll(".js'", ".cjs'") : type)
      }
    }
  }
  if (id === 'idb-keyval')
    await build({
      entryPoints: [dir + '/worker.js'],
      outfile: out + 'batch-worker.js',
      target: 'es2020',
      format: 'iife',
      minify: true,
      bundle: true,
    })
  // Measure the full public API using the same bundler settings as the RC4 report.
  async function measure(name, imports) {
    const result = await build({
      stdin: {
        contents: imports
          ? 'export {' + imports + '} from "' + name + '"'
          : 'import * as lib from "' + name + '";export {lib}',
        resolveDir: process.cwd(),
      },
      target: 'es2020',
      bundle: true,
      minify: true,
      format: 'esm',
      write: false,
      legalComments: 'none',
    })
    const js = result.outputFiles[0].contents
    const gzip = gzipSync(js, { level: 9 }).length
    return { min: js.length, gzip }
  }
  const size = (sizes[pkg.name] = await measure(pkg.name))
  const { gzip } = size
  if (id === 'idb-keyval') {
    // The main entry also rejects a value that the browser refuses after it took the request.
    // Keep the smaller compact selections below their pinned upstream equivalents.
    for (const [imports, ceiling] of [
      ['get,set', 502],
      ['get,set,getMany,setMany,createStore', 569],
    ]) {
      const compact = pkg.name + '/compact'
      for (const name of [id, pkg.name, compact])
        sizes[name + ' ' + imports] = await measure(name, imports)
      for (const key of ['min', 'gzip']) {
        if (sizes[compact + ' ' + imports][key] >= sizes[id + ' ' + imports][key])
          throw Error('Compact entry must beat upstream for ' + imports + ' in ' + key)
      }
      if (sizes[pkg.name + ' ' + imports].gzip > ceiling)
        throw Error('Partial idb-keyval bundle exceeds ' + ceiling + ' gzip bytes for ' + imports)
    }
    const reference = (sizes[id] = await measure(id))
    if (size.min >= reference.min || size.gzip >= reference.gzip)
      throw Error('idb-keyval build must beat the pinned original in both size measurements')
  }
  if (limit && gzip > limit) throw Error(pkg.name + ' exceeds its size budget')
}
console.table(sizes)
mkdirSync('artifacts', { recursive: true })
writeFileSync('artifacts/scoped-sizes.json', JSON.stringify(sizes, null, 2) + '\n')
