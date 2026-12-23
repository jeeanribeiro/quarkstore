import { build } from 'esbuild'
import { flat, sources } from './source.mjs'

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
    plugins: [sources({ db: 'packages/db/src/index.ts', sync: 'packages/sync/src/index.ts' }, ref)],
  })
  return result.outputFiles[0].text
}

export const serverSource = (ref) =>
  flat('server', [sources({ server: 'packages/sync/src/server.ts' }, ref)])
