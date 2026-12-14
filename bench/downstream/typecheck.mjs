import { execFileSync } from 'node:child_process'
import { copyFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const cwd = resolve('.cache/downstream')
copyFileSync('bench/downstream/consumer.ts', cwd + '/consumer.ts')
writeFileSync(
  cwd + '/tsconfig.json',
  JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      strict: true,
      // JupyterLab has unrelated ambient type conflicts. Check this consumer.
      // The isolated archive tests separately check our declarations in full.
      skipLibCheck: true,
      noEmit: true,
      module: 'ESNext',
      moduleResolution: 'Bundler',
      types: [],
      paths: {
        localforage: ['../../packages/localforage/dist/index.d.ts'],
        'idb-keyval': ['../../packages/idb-keyval/dist/index.d.ts'],
      },
    },
    files: ['consumer.ts'],
  }),
)
execFileSync(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '-p', '.'], {
  cwd,
  stdio: 'inherit',
})
