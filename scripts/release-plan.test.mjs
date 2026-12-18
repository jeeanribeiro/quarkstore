import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import {
  formatPlan,
  packageTag,
  publicationPlan,
  registry,
  releaseTag,
  verifyPublished,
} from './release-plan.mjs'

const hash = (bytes) => 'sha512-' + createHash('sha512').update(bytes).digest('base64')
function archive(id, version, dependencies = {}) {
  const name = '@quarkstore/' + id
  return {
    name,
    version,
    tag: releaseTag(name, version),
    archive: `quarkstore-${id}-${version}.tgz`,
    dependencies,
    integrity: hash(id),
    sha256: createHash('sha256').update(id).digest('hex'),
  }
}

const db = archive('db', '2.0.0-rc.1')
const sync = archive('sync', db.version, { [db.name]: db.version, '@noble/hashes': '1.8.0' })
const core = archive('core', '1.0.0')
const wasm = archive('wasm', '1.0.0')
const published = (pkg, integrity = pkg.integrity) => ({
  versions: { [pkg.version]: { dist: { integrity } } },
})

test('npm selects strict mode for both maintainer commands and reporting mode for CI', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'quarkstore-release-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  // Exercise the actual npm script nesting without running builds or accessing the registry.
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'))
  const fixture = { 'release:artifacts': 'node mode.mjs' }
  for (const name of ['release:check', 'release:pack']) {
    fixture[name] = scripts[name].split(' && ').at(-1)
    assert.match(fixture[name], /^npm run release:artifacts( -- --strict)?$/)
  }
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ private: true, scripts: fixture }))
  const module = new URL('./release-plan.mjs', import.meta.url)
  writeFileSync(
    join(cwd, 'mode.mjs'),
    `import { strictRelease } from ${JSON.stringify(module.href)}\nconsole.log(strictRelease())\n`,
  )
  const run = (name) => execSync('npm run --silent ' + name, { cwd, encoding: 'utf8' }).trim()
  assert.equal(run('release:artifacts'), 'false')
  assert.equal(run('release:artifacts -- --strict'), 'true')
  assert.equal(run('release:check'), 'true')
  assert.equal(run('release:pack'), 'true')
})

test('only stable and numbered release candidates have a public npm tag', () => {
  for (const [version, tag] of [
    ['2.0.0', 'latest'],
    ['2.0.0-rc.1', 'next'],
    ['10.20.30-rc.12', 'next'],
  ]) {
    const pkg = { name: db.name, version, publishConfig: { access: 'public', tag, registry } }
    assert.equal(packageTag(pkg), tag)
    pkg.publishConfig.tag = tag === 'latest' ? 'next' : 'latest'
    assert.throws(() => packageTag(pkg), /@quarkstore\/db.*publishConfig/)
  }
  for (const version of [
    '2.0',
    'v2.0.0',
    '02.0.0',
    '2.01.0',
    '2.0.00',
    '2.0.0-rc',
    '2.0.0-rc.01',
    '2.0.0-beta.1',
    '2.0.0-rc.1.2',
    '2.0.0+build',
    '2.0.0-rc.1+build',
    null,
  ])
    assert.throws(() => releaseTag(db.name, version), /@quarkstore\/db.*invalid version/)
})

test('CI groups all archives and orders new dependencies before dependents', async () => {
  const request = async (url) => {
    assert(url.startsWith('https://registry.npmjs.org/'))
    switch (url.slice(registry.length)) {
      case '@quarkstore%2fdb':
        return Response.json(published(archive('db', '1.1.0')))
      case '@quarkstore%2fsync':
        return new Response(null, { status: 404 })
      case '@quarkstore%2fcore':
        return Response.json(published(core))
      case '@quarkstore%2fwasm':
        return Response.json(published(wasm, hash('old')))
      default:
        assert.fail(url)
    }
  }
  const plan = await publicationPlan([sync, wasm, core, db], { request })
  assert.deepEqual(plan, { publish: [db, sync], unchanged: [core], changed: [wasm] })
  assert.equal(
    formatPlan(plan),
    `To publish (2)
  @quarkstore/db@2.0.0-rc.1  quarkstore-db-2.0.0-rc.1.tgz  --tag next
  @quarkstore/sync@2.0.0-rc.1  quarkstore-sync-2.0.0-rc.1.tgz  --tag next
Unchanged (1)
  @quarkstore/core@1.0.0  quarkstore-core-1.0.0.tgz  --tag latest
Changed without a new version (1)
  @quarkstore/wasm@1.0.0  quarkstore-wasm-1.0.0.tgz  --tag latest`,
  )
  const strict = await publicationPlan([sync, core, db], { request, strict: true })
  assert.deepEqual(strict, { publish: [db, sync], unchanged: [core], changed: [] })
})

test('strict mode names every changed archive, including dependencies of new packages', async () => {
  const request = async (url) => {
    if (url.endsWith('sync')) return new Response(null, { status: 404 })
    return Response.json(published(url.endsWith('db') ? db : wasm, hash('different')))
  }
  await assert.rejects(
    publicationPlan([sync, db, wasm], { strict: true, request }),
    /Changed without a new version.*@quarkstore\/db@2\.0\.0-rc\.1.*@quarkstore\/wasm@1\.0\.0/,
  )
  await assert.rejects(
    publicationPlan([sync, { ...db, version: '2.0.0' }], { request }),
    /sync.*incorrect pin.*db/,
  )
})

test('neither mode mistakes registry or metadata failures for an unpublished version', async () => {
  for (const request of [
    async () => {
      throw Error('offline')
    },
    async () => new Response(null, { status: 503 }),
    async () => new Response('not JSON'),
    async () => Response.json({}),
    async () => Response.json({ versions: [] }),
    async () => Response.json({ name: core.name, ...published(core) }),
    async () => Response.json({ versions: { [db.version]: null } }),
    async () => Response.json(published(db, 'broken')),
  ]) {
    for (const strict of [true, false])
      await assert.rejects(publicationPlan([db], { request, strict }), /db@.*registry lookup failed/)
  }
})

function verify(
  pkg,
  tags,
  { integrity = pkg.integrity, bytes, tarball = registry + pkg.archive } = {},
) {
  const data = published(pkg, integrity)
  data.versions[pkg.version].dist.tarball = tarball
  data['dist-tags'] = tags
  return verifyPublished(pkg, async (url, options) => {
    assert.equal(options.redirect, 'error')
    if (url === tarball) return new Response(bytes ?? pkg.name.split('/')[1])
    return Response.json(data)
  })
}

test('verification checks the intended tag and preserves a stable latest', async () => {
  await verify(core, { latest: core.version, next: '2.0.0-rc.2' })
  await assert.rejects(verify(core, { latest: '1.1.0' }), /expected latest/)
  await verify(db, { latest: '1.1.0', next: db.version })
  await assert.rejects(verify(db, { latest: db.version, next: db.version }), /latest must stay stable/)
  await assert.rejects(
    verify(db, { latest: '1.1.0-rc.2', next: db.version }),
    /latest must stay stable/,
  )
  await assert.rejects(verify(db, { latest: '1.1.0', next: '2.0.0-rc.2' }), /expected next/)
  await assert.rejects(verify(db, { next: db.version }), /invalid version/)
})

test('stable verification rejects a stale next and identifies the cleanup command', async () => {
  const stable = archive('db', '2.9.10')
  const latest = stable.version
  await verify(stable, { latest })
  for (const next of ['1.99.99-rc.1', '2.8.11-rc.1', '2.9.9-rc.1', '2.9.10-rc.12', latest]) {
    await assert.rejects(
      verify(stable, { latest, next }),
      /@quarkstore\/db.*npm dist-tag rm @quarkstore\/db next/,
    )
  }
  for (const next of ['2.9.11-rc.1', '2.10.0-rc.1', '3.0.0-rc.1'])
    await verify(stable, { latest, next })
})

test('verification requires published metadata and identical public npm downloads', async () => {
  const tags = { latest: core.version }
  await assert.rejects(
    verifyPublished(core, async () => new Response(null, { status: 404 })),
    /missing from npm/,
  )
  await assert.rejects(verify(core, tags, { integrity: hash('old') }), /integrity mismatch/)
  await assert.rejects(verify(core, tags, { bytes: 'old' }), /downloaded bytes differ/)
  await assert.rejects(verify(core, tags, { tarball: 'https://example.org/a.tgz' }), /public npm/)
})
