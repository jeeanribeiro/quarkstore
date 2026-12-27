import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')
const version = (id: string): string => JSON.parse(read('packages/' + id + '/package.json')).version
const guide = read('site/release-2-0.md')
const readme = read('README.md')

test('the release announcement, changelog and upgrade instructions match the packages', () => {
  const db = version('db')
  // Changes that wait for the next release come first, without a version.
  const entry = read('CHANGELOG.md').split(/^## (?!Unreleased\n)/m)[1]
  expect(entry.split(' · ')[0]).toBe(db)
  const wasm = ['moves to', 'stays at'].map((verb) => 'Wasm ' + verb + ' ' + version('wasm'))
  expect(wasm.some((text) => entry.split('\n\n')[1].includes(text))).toBe(true)
  expect(readme.match(/^> \*\*QuarkStore ([^\s*]+)/m)?.[1]).toBe(db)
  // A candidate needs its exact version. npm installs a stable release by default.
  const candidate = db.includes('-rc.')
  expect(readme).toContain(
    candidate
      ? 'npm install --save-exact @quarkstore/db@' + db + '`'
      : '\nnpm install @quarkstore/db\n',
  )
  if (!candidate) expect(readme).not.toMatch(/(release|the) candidate|@next\b|-rc\.\d/)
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

test('every package has a changelog entry, and the pages name the current string-key packages', () => {
  const entries = read('CHANGELOG.md').matchAll(/^## (\S+) · \d{4}-\d\d-\d\d$/gm)
  const versions = [...entries].map(([, name]) => name)
  for (const id of readdirSync('packages')) expect(versions, id).toContain(version(id))
  const standalone = version('quarkstore')
  for (const page of ['agents', 'packages'])
    expect(read('site/' + page + '.md'), page).toContain(standalone)
  const links = read('site/guide.md').match(/quarkstore-idb-\d[^']*?\.tgz/g)
  expect(new Set(links)).toEqual(new Set(['quarkstore-idb-' + standalone + '.tgz']))
})

test('the published sizes match the recorded esbuild gzip sizes', () => {
  const previous = JSON.parse(read('bench/db/sizes-1.1.0.json'))
  const current = JSON.parse(read('bench/db/sizes.json'))
  expect(guide).toContain('| Bundle | 1.1.0 | ' + version('db') + ' |')
  const bytes = (sizes: typeof current, name: string) =>
    sizes[name]?.esbuild.gzip.toLocaleString('en-US') ?? '–'
  const added = ['DB + related rows', 'DB + totals', 'DB + live, related rows and totals']
  for (const name of [
    'DB',
    'DB + live',
    ...added,
    'Sync client',
    'React',
    'Vue',
    'Svelte',
    'DevTools',
  ]) {
    expect(guide).toContain(`| ${name} | ${bytes(previous, name)} | ${bytes(current, name)} |`)
  }
  for (const page of [readme, read('site/answers.md')])
    for (const name of ['DB', 'DB + live']) expect(page).toContain(bytes(current, name) + ' bytes')
  expect(readme).toContain(`gzip-${(current.DB.esbuild.gzip / 1000).toFixed(2)}%20KB`)
})

test('the Docker image holds every file that the Sync server imports', () => {
  const needed = new Set(['cli'])
  for (const file of needed)
    for (const [, name] of read(`packages/sync/src/${file}.ts`).matchAll(
      /^(?:import|export) (?!type\b)[^']*'\.\/([\w-]+)\.js'/gm,
    ))
      needed.add(name)
  expect([...needed]).toEqual(expect.arrayContaining(['cli', 'server', 'service']))
  // Both the build context and the image have to let each file through.
  const patterns = (text: string) =>
    [...text.matchAll(/packages\/sync\/dist\/([\w*-]+)\.js/g)].map(
      ([, name]) => new RegExp('^' + name.replace('*', '.*') + '$'),
    )
  for (const source of ['.dockerignore', 'packages/sync/Dockerfile']) {
    const found = patterns(read(source))
    for (const file of needed)
      expect(
        found.some((pattern) => pattern.test(file)),
        `${file}.js in ${source}`,
      ).toBe(true)
  }
})
