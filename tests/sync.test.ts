import { test, expect } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { database, table } from '../packages/db/src/index'
import { createSync, merge } from '../packages/sync/src/index'
import {
  createSyncServer,
  demoCredentials,
  restoreBackup,
  type Principal,
} from '../packages/sync/src/server'
const model = () =>
  database(crypto.randomUUID(), {
    version: 1,
    tables: {
      tasks: table<{ id: string; title: string; n: number; file?: unknown }>().primaryKey('id'),
    },
  })
const setup = (file = ':memory:') =>
  createSyncServer({
    file,
    maxBatch: 2,
    authorize: (token, w): Principal | undefined =>
      w === 'demo' && ['reader', 'editor', 'owner'].includes(token)
        ? { id: token, role: token as Principal['role'] }
        : undefined,
  })
test('nested field edits and atomic arrays', () => {
  expect(merge({ a: { x: 0, y: 0 } }, { a: { x: 1, y: 0 } }, { a: { x: 0, y: 1 } })).toEqual({
    fields: [],
    value: { a: { x: 1, y: 1 } },
  })
  expect(merge({ a: [1] }, { a: [2] }, { a: [3] }).fields).toEqual(['a'])
  expect(merge({ a: 1 }, null, { a: 2 }).fields).toEqual(['$'])
  const demo = demoCredentials()
  expect(demo.authorize(demo.token, 'demo')).toBeDefined()
  expect(demo.authorize('bad', 'demo')).toBeUndefined()
})
test('durable retries, deduplication, conflicts, compaction, interrupted upload and restore', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sync-')),
    file = join(dir, 'data.sqlite'),
    copy = join(dir, 'copy.sqlite')
  let server = setup(file)
  const endpoint = await server.listen(),
    port = Number(new URL(endpoint).port)
  const config = {
    endpoint,
    workspace: 'demo',
    token: () => 'editor',
    tables: ['tasks'] as const,
    automatic: false,
    batchSize: 2,
  }
  const a = model(),
    b = model()
  let lost = true,
    interrupt = true
  const alice = createSync(a, {
    ...config,
    fetch: async (url, init) => {
      const response = await fetch(url, init)
      if (String(url).includes('action=push') && lost) {
        lost = false
        throw Error('lost ack')
      }
      if (String(url).includes('action=upload') && interrupt) {
        interrupt = false
        throw Error('lost chunk')
      }
      return response
    },
  })
  const bob = createSync(b, config)
  try {
    const row = { id: 'a', n: 0, title: 'draft' }
    await a.tasks.put(row)
    await expect(alice.start()).rejects.toThrow('lost ack')
    expect((await alice.stats()).pending).toBe(1)
    a.close()
    await server.close()
    server = setup(file)
    await server.listen(port)
    await alice.flush()
    await bob.start()
    expect(bob.getStatus().received).toBe(1)
    expect(await b.tasks.get('a')).toEqual(row)
    await a.tasks.put({ ...row, n: 1 })
    await b.tasks.put({ ...row, title: 'mine' })
    await alice.flush()
    await bob.flush()
    await alice.flush()
    expect(await a.tasks.get('a')).toEqual({ ...row, n: 1, title: 'mine' })
    await a.tasks.put({ ...row, n: 2 })
    await b.tasks.put({ ...row, n: 3 })
    await alice.flush()
    await bob.flush()
    const [conflict] = await bob.conflicts()
    expect(conflict.fields).toEqual(['n'])
    await bob.resolve(conflict, 'local')
    await bob.flush()
    await alice.flush()
    expect((await a.tasks.get('a'))?.n).toBe(3)
    await expect(bob.resolve(conflict, 'remote')).rejects.toThrow('Stale')
    await a.tasks.delete('a')
    await b.tasks.put(row)
    await alice.flush()
    await bob.flush()
    await bob.resolve((await bob.conflicts())[0], 'remote')
    expect(await b.tasks.get('a')).toBeUndefined()
    const data = new Uint8Array(162000).map((_, i) => i % 251)
    await expect(alice.upload(data)).rejects.toThrow('lost chunk')
    const ref = await alice.upload(data)
    expect((await bob.download(ref)).every((v, i) => v === data[i])).toBe(true)
    await a.tasks.bulkPut(['b', 'c', 'd', 'e'].map((id) => ({ ...row, id, file: ref })))
    await alice.flush()
    server.compact('demo')
    expect(server.cleanup('demo', Date.now() + 1)).toBe(0)
    await bob.flush()
    expect(await b.tasks.count()).toBe(4)
    await expect(a.tasks.clear()).rejects.toThrow('bulkDelete')
    await expect(a.tasks.put({ ...row, file: new Blob() })).rejects.toThrow('JSON')
    server.backup(copy)
    await server.close()
    restoreBackup(copy, join(dir, 'restored.sqlite'))
    server = setup(join(dir, 'restored.sqlite'))
    await server.listen(port)
    expect((await bob.download(ref)).length).toBe(data.length)
  } finally {
    alice.dispose()
    bob.dispose()
    a.close()
    b.close()
    await server.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 20000)
test('revoked credentials, reader restrictions, immutable local binding, invalid attachments', async () => {
  const server = setup(),
    endpoint = await server.listen(),
    db = model()
  let role = 'reader'
  const opts = {
    endpoint,
    token: () => role,
    tables: ['tasks'] as const,
    workspace: 'demo',
    automatic: false,
  }
  const sync = createSync(db, opts)
  const call = (action: string, body: any = {}, workspace = 'demo') =>
    fetch(endpoint + '/v1?workspace=' + workspace + '&action=' + action, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + role },
      body: JSON.stringify(body),
    })
  try {
    expect((await fetch(endpoint + '/health')).ok).toBe(true)
    await sync.start()
    await db.tasks.put({ id: 'x', title: 'a', n: 0 })
    await expect(sync.flush()).rejects.toThrow('403')
    role = 'expired'
    await expect(sync.flush()).rejects.toThrow('403')
    role = 'owner'
    await expect(sync.flush()).rejects.toThrow('mismatch')
    expect((await call('pull', {}, 'other')).status).toBe(403)
    expect((await call('metrics')).ok).toBe(true)
    expect(
      (await call('upload', { hash: '0'.repeat(64), offset: 0, data: 'YQ==', end: true })).status,
    ).toBe(422)
    expect(
      (
        await call('push', {
          operations: [
            { id: 'id', revision: 0, key: 'k', table: 'tasks', value: { $attachment: '1'.repeat(64) } },
          ],
        })
      ).status,
    ).toBe(409)
    sync.dispose()
    const wrong = createSync(db, { ...opts, workspace: 'other' })
    await expect(wrong.flush()).rejects.toThrow('separate')
    wrong.dispose()
  } finally {
    sync.dispose()
    db.close()
    await server.close()
  }
})
