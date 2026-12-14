import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'

export async function exportImport() {
  const archive = resolve('.cache/advanced/dexie-export-import-4.4.2.tgz')
  let bytes
  try {
    bytes = readFileSync(archive)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    const res = await fetch(
      'https://registry.npmjs.org/dexie-export-import/-/dexie-export-import-4.4.2.tgz',
      { signal: AbortSignal.timeout(60000) },
    )
    if (!res.ok) throw Error('Could not fetch dexie-export-import')
    bytes = Buffer.from(await res.arrayBuffer())
  }
  if (
    createHash('sha512').update(bytes).digest('base64') !==
    'bvDkLkgvo1ZDpfiAi11Jj6CmaCJx9QUrhA5Q8T3MMQHDcFqlC8lZdhg151+jj3gvqEPEyvryYF9/kJZeC34sOw=='
  )
    throw Error('Unexpected export-import archive')
  writeFileSync(archive, bytes)
  const file = resolve('.cache/advanced/export-import.mjs')
  writeFileSync(file, execFileSync('tar', ['-xOf', archive, 'package/dist/dexie-export-import.mjs']))
  return file
}
