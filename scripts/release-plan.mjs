import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

export const registry = 'https://registry.npmjs.org/'
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-rc\.(0|[1-9]\d*))?$/

export function strictRelease() {
  return process.argv.includes('--strict')
}

export function releaseTag(name, version) {
  assert(
    typeof version === 'string' && versionPattern.test(version),
    `${name}: invalid version ${version}`,
  )
  return version.includes('-rc.') ? 'next' : 'latest'
}

function newerThanStable(next, stable) {
  const target = typeof next === 'string' && versionPattern.exec(next)
  if (!target) return false
  const current = versionPattern.exec(stable)
  // A candidate with the same major, minor and patch is older than the stable release.
  for (let i = 1; i <= 3; i++) {
    if (target[i] !== current[i]) return BigInt(target[i]) > BigInt(current[i])
  }
  return false
}

export function packageTag({ name, version, publishConfig }) {
  const tag = releaseTag(name, version)
  assert.deepEqual(
    publishConfig,
    { access: 'public', tag, registry },
    `${name}@${version}: expected public npm publishConfig with tag ${tag}`,
  )
  return tag
}

// Check pins against the complete workspace before filtering out published packages.
export function dependencyOrder(packages) {
  const byName = new Map(packages.map((pkg) => [pkg.name, pkg]))
  assert.equal(byName.size, packages.length, 'Duplicate release package')
  const visiting = new Set()
  const ordered = new Set()
  function visit(pkg) {
    if (ordered.has(pkg)) return
    assert(!visiting.has(pkg), 'Circular release dependency at ' + pkg.name)
    visiting.add(pkg)
    for (const [name, pin] of Object.entries(pkg.dependencies || {})) {
      if (!name.startsWith('@quarkstore/') && name !== 'quarkstore-idb') continue
      const dependency = byName.get(name)
      assert(dependency && dependency.version === pin, `${pkg.name}: incorrect pin ${name}@${pin}`)
      visit(dependency)
    }
    visiting.delete(pkg)
    ordered.add(pkg)
  }
  for (const pkg of packages) visit(pkg)
  return [...ordered]
}

async function lookup({ name, version }, request) {
  try {
    const response = await request(registry + name.replace('/', '%2f'), { redirect: 'error' })
    if (response.status === 404) return null
    assert(response.ok, 'HTTP ' + response.status)
    const data = await response.json()
    if (data?.name !== undefined) assert.equal(data.name, name, 'Unexpected registry package')
    const versions = data?.versions
    assert(versions && typeof versions === 'object' && !Array.isArray(versions), 'Invalid versions')
    if (!Object.hasOwn(versions, version)) return null
    const dist = versions[version]?.dist
    assert(
      typeof dist?.integrity === 'string' && /^sha512-[A-Za-z0-9+/]{86}==$/.test(dist.integrity),
      'Invalid dist.integrity',
    )
    return { dist, tags: data['dist-tags'] }
  } catch (cause) {
    throw new Error(`${name}@${version}: registry lookup failed (${cause.message})`, { cause })
  }
}

export async function publicationPlan(packages, { strict = false, request = fetch } = {}) {
  const plan = { publish: [], unchanged: [], changed: [] }
  for (const pkg of dependencyOrder(packages)) {
    const remote = await lookup(pkg, request)
    if (!remote) plan.publish.push(pkg)
    else if (remote.dist.integrity === pkg.integrity) plan.unchanged.push(pkg)
    else plan.changed.push(pkg)
  }
  if (strict && plan.changed.length) {
    const names = plan.changed.map((p) => p.name + '@' + p.version)
    throw Error('Changed without a new version: ' + names.join(', '))
  }
  return plan
}

export function formatPlan({ publish, unchanged, changed }) {
  const lines = []
  for (const [heading, packages] of [
    ['To publish', publish],
    ['Unchanged', unchanged],
    ['Changed without a new version', changed],
  ]) {
    lines.push(`${heading} (${packages.length})`)
    for (const pkg of packages)
      lines.push(`  ${pkg.name}@${pkg.version}  ${pkg.archive}  --tag ${pkg.tag}`)
  }
  return lines.join('\n')
}

export async function verifyPublished(pkg, request = fetch) {
  const { name, version, integrity, sha256 } = pkg
  const tag = releaseTag(name, version)
  const remote = await lookup(pkg, request)
  assert(remote, `${name}@${version} is missing from npm`)
  const { dist, tags } = remote
  assert.equal(tags?.[tag], version, `${name}: expected ${tag} to point to ${version}`)
  if (tag === 'next') {
    assert.equal(releaseTag(name, tags.latest), 'latest', name + ': latest must stay stable')
  } else if (Object.hasOwn(tags, 'next')) {
    assert(
      newerThanStable(tags.next, version),
      `${name}: next (${tags.next}) must be newer than ${version}. Run npm dist-tag rm ${name} next`,
    )
  }
  assert.equal(dist.integrity, integrity, name + ': registry integrity mismatch')
  assert(dist.tarball?.startsWith(registry), name + ': expected a public npm tarball')
  const tar = await request(dist.tarball, { redirect: 'error' })
  assert(tar.ok, `${name}: tarball HTTP ${tar.status}`)
  const digest = createHash('sha256')
    .update(new Uint8Array(await tar.arrayBuffer()))
    .digest('hex')
  assert.equal(digest, sha256, name + ': downloaded bytes differ')
}
