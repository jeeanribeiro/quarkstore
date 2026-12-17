import { build } from 'esbuild'
import { copyFileSync, readdirSync, mkdirSync } from 'node:fs'
import { platform, metadata } from './packages.mjs'
for (const name of platform) {
  const { dir } = metadata(name)
  mkdirSync(dir + '/dist', { recursive: true })
  const entries = readdirSync(dir + '/src').filter((file) => file.endsWith('.ts'))
  for (const file of entries) {
    const types = file.replace(/\.ts$/, '.d.ts')
    copyFileSync('.cache/platform-types/' + name + '/src/' + types, dir + '/dist/' + types)
  }
  await build({
    entryPoints: entries.map((file) => dir + '/src/' + file),
    outdir: dir + '/dist',
    platform: 'neutral',
    format: 'esm',
    target: name === 'sync' ? 'es2022' : 'es2020',
    // These modules have no inherited setters. Emit ordinary assignments for ES2020.
    tsconfigRaw:
      name === 'db' || name === 'reactive'
        ? { compilerOptions: { useDefineForClassFields: false } }
        : {},
  })
}
