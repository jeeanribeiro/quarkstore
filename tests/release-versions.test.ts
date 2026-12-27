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

test('the comparison with other TanStack DB collections matches its measurements', () => {
  const page = read('packages/tanstack-db/README.md')
  type Row = {
    name: string
    version: string
    size: number
    pairs: number
    section: string
    operation: string
    baseline: string
    p50: number
    base: number
  }
  const rows = JSON.parse(read('bench/db/tanstack-summary.json')) as Row[]
  const short = (value: number) =>
    value < 10 ? value.toFixed(1) : Math.round(value).toLocaleString('en-US')
  type Name = 'quark' | 'official' | 'indexed' | 'dexie'
  // The median of one collection as the README writes it.
  const median = (browser: string, size: number, operation: string, name: Name, memory = false) => {
    const found = rows.filter(
      (row) =>
        row.name === browser &&
        row.size === size &&
        row.operation === operation &&
        row.section === (memory ? 'Heap bytes' : 'DB'),
    )
    const value =
      name === 'quark' ? found[0].p50 : found.find(({ baseline }) => baseline === name)!.base
    return memory ? short(value / 1e6) + ' MB' : short(value) + ' ms'
  }
  const line = (label: string, ...args: [string, number, string, boolean?]) => {
    const [browser, size, operation, memory] = args,
      cells = (['quark', 'official', 'dexie'] as const).map((name) =>
        median(browser, size, operation, name, memory),
      )
    expect(page).toContain(`| ${[label, ...cells].join(' | ')} |`)
  }
  const about = (browser: string) => rows.find(({ name }) => name === browser)!
  for (const [label, operation, memory] of [
    ['First 50 tasks on a new page', 'open'],
    ['Memory with these tasks', 'open', true],
    ['Next 50 tasks', 'next'],
    ['First 50 tasks of a project', 'filter'],
    ['Save a change and show it', 'updateShown'],
    ['Save a new task and show it', 'insertShown'],
    ['Save 1,000 new tasks', 'insert1000'],
    ['Show a change from another tab', 'ask'],
    ['Count the tasks by status', 'count'],
    ['Count them on a new page', 'openCount'],
  ] as const)
    line(label, 'chromium', 100_000, operation, memory)
  for (const browser of ['Firefox', 'WebKit']) {
    const name = browser.toLowerCase()
    line('First 50 tasks on a new page, ' + browser, name, 100_000, 'open')
    line('Save 1,000 new tasks, ' + browser, name, 100_000, 'insert1000')
    line('Count the tasks by status, ' + browser, name, 100_000, 'count')
  }
  const slower = (browser: string, size: number, baseline: string) =>
    rows
      .filter(
        (row) =>
          row.name === browser &&
          row.size === size &&
          row.baseline === baseline &&
          row.section === 'DB' &&
          row.p50 > row.base,
      )
      .map(({ operation }) => operation)
  for (const browser of ['chromium', 'firefox', 'webkit']) {
    expect(slower(browser, 100_000, 'dexie')).toEqual(expect.arrayContaining(['next', 'count']))
    expect(slower(browser, 100_000, 'official')).toEqual(
      expect.arrayContaining(['next', 'count', 'ask']),
    )
  }
  expect(slower('chromium', 1000, 'official')).toEqual([
    'next',
    'filter',
    'filterAgain',
    'update',
    'updateShown',
    'insert',
    'insertShown',
    'count',
    'ask',
  ])
  const each = (operation: string) =>
    (['quark', 'official', 'dexie'] as const).map((name) => median('chromium', 1000, operation, name))
  const [first, total] = ['open', 'count'].map(each)
  for (const claim of [
    `shows another project in ${median('chromium', 100_000, 'filterAgain', 'indexed')}`,
    `holds ${median('chromium', 100_000, 'open', 'indexed', true)}`,
    `saves a change in ${median('chromium', 100_000, 'update', 'dexie')}`,
    `takes ${first[0]} with QuarkStore, ${first[1]} with TanStack DB and ${first[2]} with`,
    `The total takes ${total[0]}, ${total[1]} and ${total[2]}.`,
    `100,000 tasks in Chromium ${parseInt(about('chromium').version)}`,
    `100,000 tasks in Firefox ${parseInt(about('firefox').version)} and WebKit ${about('webkit').version}`,
    `from ${about('chromium').pairs} runs in Chromium, ${about('firefox').pairs} in Firefox and ${about('webkit').pairs} in a worker of WebKit`,
  ])
    expect(page).toContain(claim)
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
