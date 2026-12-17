import { expect, test, vi } from 'vitest'
import { Agent, request } from 'node:http'
import { database, table } from '../packages/db/src/index'
import { createSync, merge } from '../packages/sync/src/index'
import { createSyncServer, demoCredentials } from '../packages/sync/src/server'
const model = () =>
  database(crypto.randomUUID(), {
    version: 1,
    tables: { docs: table<{ id: number; v?: string }>().primaryKey('id') },
  })
test('automatic replication, SSE, listeners, resume after offline writes', async () => {
  const auth = demoCredentials()
  const server = createSyncServer({ file: ':memory:', authorize: auth.authorize })
  const endpoint = await server.listen()
  const config = {
    endpoint,
    token: () => auth.token,
    workspace: 'demo',
    tables: ['docs'] as const,
    interval: 300,
  }
  const a = model(),
    b = model()
  const writer = createSync(a, config),
    reader = createSync(b, config)
  const spy = vi.fn(),
    off = reader.subscribe(spy)
  try {
    expect(() => createSync(a, config)).toThrow('duplicate')
    await writer.start()
    await reader.start()
    await a.docs.add({ id: 1 })
    await vi.waitFor(async () => expect(await b.docs.get(1)).toEqual({ id: 1 }), { timeout: 5000 })
    reader.stop()
    writer.stop()
    await b.docs.put({ id: 2 })
    await a.docs.put({ id: 3 })
    await Promise.all([reader.start(), reader.flush()])
    await writer.start()
    await vi.waitFor(async () => expect(await a.docs.count()).toBe(3), { timeout: 5000 })
    expect(spy).toHaveBeenCalled()
    const codec = {
      encode: (data: Uint8Array) => data.slice().reverse(),
      decode: (data: Uint8Array) => data.slice().reverse(),
    }
    const bytes = new Uint8Array([9, 4, 1])
    const ref = await writer.upload(bytes, codec)
    await expect(reader.download(ref)).rejects.toThrow('codec')
    expect(await reader.download(ref, codec)).toEqual(bytes)
    const abort = new AbortController()
    abort.abort()
    await expect(writer.upload(bytes, undefined, abort.signal)).rejects.toThrow()
    await expect(reader.download({ ...ref, $attachment: '1'.repeat(64) })).rejects.toThrow('404')
  } finally {
    off()
    writer.dispose()
    reader.dispose()
    a.close()
    b.close()
    await server.close()
  }
  await expect(writer.flush()).rejects.toThrow('disposed')
}, 20000)
test('workspace limits reject the whole batch and preserve receipts', async () => {
  const auth = demoCredentials()
  const server = createSyncServer({
    file: ':memory:',
    authorize: auth.authorize,
    maxBatch: 1,
    maxStorage: 512,
    maxRequest: 1200,
    maxAttachment: 10,
  })
  const endpoint = await server.listen()
  const call = (action: string, body: unknown = {}, token = auth.token) =>
    fetch(endpoint + '/v1?workspace=demo&action=' + action, {
      method: 'POST',
      headers: { authorization: token ? 'Bearer ' + token : '' },
      body: JSON.stringify(body),
    })
  const op = { table: 'docs', key: 1, id: 'first', revision: 0, value: { id: 1 } }
  try {
    expect((await call('push', { operations: [op, op] })).status).toBe(413)
    expect(
      (await call('push', { operations: [{ ...op, value: { id: 1, v: 'x'.repeat(500) } }] })).status,
    ).toBe(507)
    expect((await call('pull')).ok).toBe(true)
    expect((await (await call('pull')).json()).changes).toHaveLength(0)
    expect((await call('push', { operations: [op] })).ok).toBe(true)
    expect(
      (await call('upload', { data: btoa('abcdefghijk'), offset: 0, hash: 'c'.repeat(64) })).status,
    ).toBe(413)
    expect(
      (await call('push', { operations: [{ ...op, value: { v: 'a'.repeat(1200) } }] })).status,
    ).toBe(413)
    expect((await call('cleanup')).status).toBe(200)
    expect((await call('compact')).status).toBe(200)
    expect((await call('missing')).status).toBe(404)
    expect((await call('pull', {}, '')).status).toBe(401)
    expect((await call('pull', { cursor: -1 })).status).toBe(400)
    expect((await call('pull', {}, 'invalid')).status).toBe(403)
  } finally {
    await server.close()
  }
})
test('a malformed request target or a failing authorizer cannot end the process', async () => {
  const server = createSyncServer({
    file: ':memory:',
    authorize: () => {
      throw Object.assign(Error('upstream'), { status: 'unavailable' })
    },
  })
  const endpoint = await server.listen()
  try {
    // Neither an empty host nor an invalid port is a URL.
    for (const target of ['//', '//a:99999999/v1'])
      expect((await fetch(endpoint + target)).status).toBe(400)
    await expect(
      fetch(endpoint + '/v1?workspace=demo', {
        method: 'POST',
        headers: { authorization: 'Bearer x' },
      }),
    ).rejects.toThrow()
    expect((await fetch(endpoint + '/health')).ok).toBe(true)
  } finally {
    await server.close()
  }
})
test('the connection of an oversized request answers the next one', async () => {
  const auth = demoCredentials()
  const server = createSyncServer({ file: ':memory:', authorize: auth.authorize, maxRequest: 1200 })
  const endpoint = await server.listen(),
    agent = new Agent({ keepAlive: true, maxSockets: 1 })
  const sockets = new Set<unknown>()
  const post = (action: string, body: string) =>
    new Promise<number | undefined>((resolve, reject) => {
      const req = request(
        endpoint + '/v1?workspace=demo&action=' + action,
        { agent, method: 'POST', headers: { authorization: 'Bearer ' + auth.token }, timeout: 2000 },
        (res) => res.resume().on('end', () => resolve(res.statusCode)),
      )
      req.on('socket', (socket) => sockets.add(socket))
      req.on('timeout', () => req.destroy(Error('No answer')))
      req.on('error', reject)
      req.end(body)
    })
  try {
    expect(await post('push', JSON.stringify({ operations: ['x'.repeat(3000000)] }))).toBe(413)
    expect(await post('pull', '{}')).toBe(200)
    expect(sockets.size).toBe(1)
  } finally {
    agent.destroy()
    await server.close()
  }
})
test('attachment references are indivisible across nested fields', () => {
  const base = { file: { $attachment: 'a', size: 3 } },
    local = { file: { $attachment: 'b', size: 3 } },
    remote = { file: { $attachment: 'a', size: 1 } }
  expect(merge(base, local, remote).fields).toEqual(['file'])
  expect(merge(base, local, local).fields).toEqual([])
  expect(merge(null, { x: 1 }, { y: 1 }).value).toEqual({ x: 1, y: 1 })
})

test('sync rejects invalid configuration, identity mismatches and corrupt multi-chunk responses', async () => {
  const db = model()
  const transport = vi.fn<typeof fetch>()
  const options = {
    endpoint: 'http://localhost',
    workspace: 'demo',
    userId: 'alice',
    automatic: false,
    tables: ['docs'] as const,
    token: () => 'token',
    fetch: transport,
  }
  expect(() => createSync(db, { ...options, batchSize: 0 })).toThrow('Invalid batch size')
  const sync = createSync(db, options)
  const ref = { size: 2, encoding: 'raw' as const, $attachment: 'b'.repeat(64) }
  const reply = (body: unknown) => transport.mockResolvedValueOnce(Response.json(body))
  try {
    reply({ id: 'other' })
    await expect(sync.flush()).rejects.toThrow('Authenticated user mismatch')
    for (const size of [-1, 2 ** 27, 1.5]) {
      reply({ size, data: '' })
      await expect(sync.download(ref)).rejects.toThrow('Invalid attachment size')
    }
    reply({ size: 2, data: btoa('A') })
    reply({ size: 1, data: '' })
    await expect(sync.download(ref)).rejects.toThrow('Invalid attachment size')
    reply({ size: 2, data: btoa('ABC') })
    await expect(sync.download(ref)).rejects.toThrow('Invalid attachment size')
    reply({ size: 2, data: '' })
    await expect(sync.download(ref)).rejects.toThrow('Truncated attachment')
    reply({ size: 2, data: btoa('AB') })
    await expect(sync.download(ref)).rejects.toThrow('Corrupt attachment')
    expect(transport).toHaveBeenCalledTimes(9)
  } finally {
    sync.dispose()
    db.close()
  }
})
