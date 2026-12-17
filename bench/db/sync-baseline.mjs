import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { build, transform } from 'esbuild'

// Use the same compiler and installed dependencies for both revisions.
export async function bundle(ref, globalName = ref ? 'stable' : 'candidate') {
  const result = await build({
    stdin: {
      contents: 'export { database, table } from "db"; export { createSync } from "sync"',
      resolveDir: process.cwd(),
    },
    bundle: true,
    target: 'es2022',
    minify: true,
    tsconfigRaw: {},
    globalName,
    write: false,
    plugins: [
      {
        name: 'source',
        setup(b) {
          b.onResolve({ filter: /^(db|sync)$/ }, ({ path }) => ({ path, namespace: 'source' }))
          b.onLoad({ filter: /.*/, namespace: 'source' }, ({ path }) => {
            const file = 'packages/' + path + '/src/index.ts'
            return {
              contents: ref ? execFileSync('git', ['show', ref + ':' + file]) : readFileSync(file),
              loader: 'ts',
              resolveDir: process.cwd(),
            }
          })
        },
      },
    ],
  })
  return result.outputFiles[0].text
}

export async function serverSource(ref) {
  const ts = execFileSync('git', ['show', ref + ':packages/sync/src/server.ts'])
  const { code } = await transform(ts, { loader: 'ts', target: 'es2022', format: 'esm' })
  return code
}
