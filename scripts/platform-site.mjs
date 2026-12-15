import { readFileSync, copyFileSync, mkdirSync, existsSync, readdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { platform, metadata, npm } from './packages.mjs'
const dir = 'site/public/platform/'
mkdirSync('artifacts', { recursive: true })
mkdirSync(dir, { recursive: true })
const manifest = []
for (const name of [...platform, 'wasm']) {
  const { dir: source, archive, pkg } = metadata(name)
  if (name === 'wasm' && !existsSync(source + '/dist/codec.wasm'))
    throw Error('Run npm run wasm:build first')
  npm(['pack', './' + source, '--json', '--ignore-scripts', '--pack-destination', 'artifacts'])
  const file = 'artifacts/' + archive,
    sha = createHash('sha256').update(readFileSync(file)).digest('hex')
  writeFileSync(file + '.sha256', sha + '  ' + archive + '\n')
  for (const ext of ['', '.sha256']) copyFileSync(file + ext, dir + archive + ext)
  manifest.push({ name: pkg.name, archive, sha })
}
writeFileSync(dir + 'manifest.json', JSON.stringify(manifest, null, 2))
for (const file of readdirSync('bench/db/results').filter((name) => name.endsWith('.json')))
  copyFileSync('bench/db/results/' + file, dir + file)
for (const file of ['sizes.json', 'summary.json']) copyFileSync('bench/db/' + file, dir + file)
