import { expect, test } from 'vitest'
import { database, table } from '../packages/db/src/index'
import { discover, importStore, backup, restore } from '../packages/db/src/migrate'
const make = () =>
  database(crypto.randomUUID(), {
    version: 1,
    tables: { files: table<{ id: number; data: unknown }>().primaryKey('id') },
  })
test('resume and verify staged database including binary values', async () => {
  const db = make(),
    dest = make(),
    copy = make()
  await db.files.bulkPut(
    [
      new Date(1),
      new Uint32Array([3]),
      new Blob(['hello']),
      new Map([[true, new Set([2n, undefined, NaN])]]),
    ].map((data, id) => ({ id, data })),
  )
  const [source] = await discover(db.name)
  const options = { chunkSize: 2, map: (row: any) => row }
  await expect(importStore(source, db.files, options)).rejects.toThrow('separate')
  expect(await importStore(source, dest.files, { ...options, dryRun: true })).toMatchObject({
    count: 4,
    verified: false,
  })
  expect(await dest.files.count()).toBe(0)
  const cancel = new AbortController()
  await expect(
    importStore(source, dest.files, {
      ...options,
      signal: cancel.signal,
      onProgress() {
        cancel.abort()
      },
    }),
  ).rejects.toThrow()
  expect(await dest.files.count()).toBe(2)
  expect(await importStore(source, dest.files, { ...options, resume: true })).toMatchObject({
    count: 4,
    verified: true,
  })
  await restore(copy, backup(dest, { chunkSize: 2 }))
  expect(await copy.files.toArray()).toEqual(await db.files.toArray())
  await expect(restore(make(), [])).rejects.toThrow('Incomplete')
  for (const d of [db, dest, copy]) d.close()
})
