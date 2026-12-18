import { expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'

test.each([
  ['db', 'migrate', 'dist/migrate.d.ts'],
  ['sync', 'server', 'dist/server.d.ts'],
  ['wasm', 'frames', 'frames.d.ts'],
])('%s/%s resolves declarations under node10 without exports or path aliases', (pkg, entry, file) => {
  const root = resolve('packages', pkg)
  const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
  expect(manifest.typesVersions?.['*']?.[entry]).toEqual([file])
  const { resolvedModule } = ts.resolveModuleName(
    '@quarkstore/' + pkg + '/' + entry,
    resolve('consumer.ts'),
    { moduleResolution: ts.ModuleResolutionKind.Node10 },
    ts.sys,
  )
  expect(resolvedModule && resolve(resolvedModule.resolvedFileName)).toBe(resolve(root, file))
})
