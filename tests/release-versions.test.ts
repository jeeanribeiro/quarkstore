import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const version = (id: string): string => JSON.parse(read('packages/' + id + '/package.json')).version
const guide = read('site/release-2-0.md')
const readme = read('README.md')

test('the release announcement, changelog and upgrade instructions match the packages', () => {
  const db = version('db')
  const entry = read('CHANGELOG.md').split(/^## /m)[1]
  expect(entry.split(' · ')[0]).toBe(db)
  expect(entry.split('\n\n')[1]).toContain('Wasm moves to ' + version('wasm') + '.')
  expect(readme.match(/^> \*\*QuarkStore (\S+)/m)?.[1]).toBe(db)
  expect(readme).toContain('npm install --save-exact @quarkstore/db@' + db + '`')
  expect(guide.split('\n')[0]).toBe('# QuarkStore ' + db)
  expect(read('site/agents.md')).toContain('Use @quarkstore/db ' + db + ' for local storage.')
  expect(read('site/answers.md')).toContain('## What changed in ' + db + '?')
  expect(read('site/packages.md')).toContain('[QuarkStore ' + db + '](./release-2-0.md)')

  // Rollback examples deliberately pin the previous release.
  const install = guide.split('## Go back to')[0]
  const commands = (install.match(/^npm install .+$/gm) ?? []).join(' ').split(/\s+/)
  for (const id of ['db', 'wasm']) {
    expect(commands).toContain('@quarkstore/' + id + '@' + version(id))
  }
  for (const id of ['db', 'devtools', 'react', 'reactive', 'svelte', 'sync', 'vue', 'wasm']) {
    const expected = '@quarkstore/' + id + '@' + version(id)
    const pins = (install + '\n' + readme).match(new RegExp('@quarkstore/' + id + '@[^\\s`]+', 'g'))
    expect(new Set(pins), id).toEqual(new Set([expected]))
  }
})

test('the upgrade table compares the recorded esbuild gzip sizes', () => {
  const previous = JSON.parse(read('bench/db/sizes-1.1.0.json'))
  const current = JSON.parse(read('bench/db/sizes.json'))
  expect(guide).toContain('| Bundle | 1.1.0 | ' + version('db') + ' |')
  for (const name of ['DB', 'DB + live', 'Sync client', 'React', 'Vue', 'Svelte', 'DevTools']) {
    const bytes = [previous, current].map((sizes) => sizes[name].esbuild.gzip.toLocaleString('en-US'))
    expect(guide).toContain(`| ${name} | ${bytes[0]} | ${bytes[1]} |`)
  }
})
