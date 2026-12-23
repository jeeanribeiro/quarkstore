import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { build } from 'esbuild'

// An esbuild plugin that takes imports from the TypeScript sources of one Git revision, or of the
// working tree without one. `files` maps each import to its file, which brings those next to it.
export const sources = (files, ref) => ({
  name: 'sources',
  setup(build) {
    const namespace = 'sources'
    build.onResolve({ filter: /.*/ }, ({ path, importer, namespace: from }) => {
      if (Object.hasOwn(files, path)) return { path: files[path].replaceAll('\\', '/'), namespace }
      if (from === namespace && path.startsWith('./'))
        return { path: posix.join(posix.dirname(importer), path.replace(/\.js$/, '.ts')), namespace }
    })
    build.onLoad({ filter: /.*/, namespace }, ({ path }) => ({
      contents: ref
        ? execFileSync('git', ['show', ref + ':' + path], { stdio: ['ignore', 'pipe', 'pipe'] })
        : readFileSync(path),
      loader: 'ts',
      resolveDir: process.cwd(),
    }))
  },
})
// One module with everything that an entry point imports.
export async function flat(entry, plugins = []) {
  const { outputFiles } = await build({
    stdin: { contents: 'export * from ' + JSON.stringify(entry), resolveDir: process.cwd() },
    plugins,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'es2022',
    tsconfigRaw: {},
    write: false,
  })
  return outputFiles[0].text
}
