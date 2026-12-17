import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import { npm } from './packages.mjs'

const packages = JSON.parse(readFileSync('artifacts/release.json', 'utf8'))
const cwd = mkdtempSync(join(tmpdir(), 'quarkstore-registry-'))
try {
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
  npm(
    [
      'install',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--prefer-online',
      '--registry=https://registry.npmjs.org/',
      ...packages.map((p) => p.name + '@' + p.version),
      'fake-indexeddb@6',
      '@types/node@22',
      'typescript@5.9.3',
      'react@19',
      '@types/react@19',
      'vue@3',
      'svelte@5',
    ],
    cwd,
  )
  const lock = JSON.parse(readFileSync(join(cwd, 'package-lock.json'), 'utf8'))
  for (const p of packages) {
    const record = lock.packages['node_modules/' + p.name]
    assert.equal(record.version, p.version)
    assert.equal(record.integrity, p.integrity, p.name)
    assert(record.resolved.startsWith('https://registry.npmjs.org/'))
  }
  const code = Array.from(
    readFileSync('README.md', 'utf8').matchAll(/\x60\x60\x60ts\n([\s\S]*?)\x60\x60\x60/g),
    (m) => m[1],
  )
  assert.equal(code.length, 2)
  const script = [
    "import 'fake-indexeddb/auto'",
    "import assert from 'node:assert/strict'",
    ...packages.map((p) => "await import('" + p.name + "')"),
    code[0],
    'assert.equal((await open.toArray()).length, 1)',
    "assert.equal(open.explain().strategy, 'index')",
    code[1],
    'assert.equal((await open.toArray()).length, 0)',
    'db.close()',
  ].join('\n')
  writeFileSync(join(cwd, 'consumer.ts'), script)
  const run = (args) => execFileSync(process.execPath, args, { cwd, stdio: 'inherit' })
  run([
    'node_modules/typescript/bin/tsc',
    '--module',
    'nodenext',
    '--target',
    'es2022',
    '--strict',
    'consumer.ts',
  ])
  run(['consumer.js'])
  console.log(
    'Installed from the public registry and verified all',
    packages.length,
    'packages and README examples',
  )
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
