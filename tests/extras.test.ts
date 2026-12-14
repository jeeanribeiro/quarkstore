import { expect, vi, test } from 'vitest'
import { createCache } from '../packages/quarkstore/src/cache.js'
import { createSyncedStore } from '../packages/quarkstore/src/sync.js'
import { instrument } from '../packages/quarkstore/src/devtools.js'

test('cache TTL, deletion, replacement, index cleanup and byte sizes', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000)
  const c = createCache({ ttl: 100 })
  try {
    await c.set('a', 'é')
    await c.set('b', new Uint8Array(8), { ttl: 200 })
    expect(await c.stats()).toEqual({ count: 2, bytes: 12 })
    clock.mockReturnValue(1100)
    expect(await c.purge()).toBe(1)
    expect(await c.get('a')).toBeUndefined()
    await c.set('a', new Blob(['hello']))
    expect(await c.stats()).toEqual({ count: 2, bytes: 13 })
    await c.set('a', 0, { ttl: 0 })
    expect(await c.get('a')).toBeUndefined()
    clock.mockReturnValue(1200)
    expect(await c.stats()).toEqual({ count: 0, bytes: 0 })
    await c.set('', true)
    await c.delete('')
    await c.delete('absent')
    await expect(c.set('a', 1, { ttl: -1 })).rejects.toThrow()
    await expect(c.set('a', undefined)).rejects.toThrow()
    await expect(c.get(0 as never)).rejects.toThrow()
    await c.clear()
  } finally {
    c.close()
    clock.mockRestore()
  }
})
test('atomic LRU, rejected writes restore evicted keys and totals', async () => {
  const o = { name: crypto.randomUUID(), maxEntries: 2, maxBytes: 5, sizeOf: (v: string) => v.length }
  const a = createCache(o),
    b = createCache(o)
  await Promise.all([a.set('x', 'aa'), b.set('y', 'b')])
  expect(await a.get('x')).toBe('aa')
  await b.set('z', 'c')
  expect(await a.get('y')).toBeUndefined()
  await expect(b.set('x', 'abcdef')).rejects.toThrow('maxBytes')
  expect(await a.get('x')).toBe('aa')
  await b.set('x', '12345')
  expect(await a.stats()).toEqual({ bytes: 5, count: 1 })
  expect(await a.get('z')).toBeUndefined()
  await a.delete('x')
  expect(await a.purge()).toBe(0)
  a.close()
  b.close()
  expect(() => createCache({ ttl: -1 })).toThrow()
})
test('watch after commit, filter, unsubscribe, rollback and errors from listeners', async () => {
  const o = { name: crypto.randomUUID() }
  const a = createSyncedStore(o),
    b = createSyncedStore(o)
  const spy = vi.fn(),
    remote = vi.fn(),
    log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const off = b.watch('x', remote)
  a.watch(null, spy)
  a.watch('x', () => {
    throw Error('observer')
  })
  try {
    await a.set('y', 2)
    await a.setMany([
      ['x', 1],
      ['other', 2],
    ])
    await expect(a.set('x', () => {})).rejects.toThrow()
    await a.clear()
    await vi.waitFor(() => expect(remote).toHaveBeenCalledTimes(2))
    expect(log).toHaveBeenCalledTimes(2)
    expect(spy).toHaveBeenCalledTimes(3)
    expect(remote).toHaveBeenCalledWith({ type: 'set', keys: ['x', 'other'] })
    off()
    await a.delete('x')
    await a.setMany([])
    expect(spy).toHaveBeenCalledTimes(4)
    expect(remote).toHaveBeenCalledTimes(2)
  } finally {
    a.close()
    b.close()
    log.mockRestore()
  }
  expect(() => a.watch(null, spy)).toThrow()
})
test('close drains committed sends and releases the channel even when a pending write fails', async () => {
  const opt = { name: crypto.randomUUID() }
  const sender = createSyncedStore(opt)
  const peer = createSyncedStore(opt)
  const local = vi.fn()
  const remote = vi.fn()
  sender.watch(null, local)
  peer.watch(null, remote)
  const close = vi.spyOn(BroadcastChannel.prototype, 'close')
  try {
    const pending = Promise.allSettled([
      sender.set('a', 1),
      sender.set('bad', () => {}),
      sender.update('a', () => 2),
      sender.setMany([]),
      sender.deleteMany(['b']),
      sender.clear(),
    ])
    sender.close()
    sender.close()
    expect(close).not.toHaveBeenCalled()
    await expect(sender.set('later', 1)).rejects.toThrow('closed')
    expect((await pending).map((r) => r.status)).toEqual([
      'fulfilled',
      'rejected',
      'fulfilled',
      'fulfilled',
      'fulfilled',
      'fulfilled',
    ])
    expect(close).toHaveBeenCalledTimes(1)
    expect(local).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(remote).toHaveBeenCalledTimes(4))
    expect(remote.mock.calls.map(([change]) => change)).toEqual([
      { type: 'set', keys: ['a'] },
      { type: 'set', keys: ['a'] },
      { type: 'delete', keys: ['b'] },
      { type: 'clear', keys: [] },
    ])
    expect(await peer.count()).toBe(0)
    const rejected = createSyncedStore(opt)
    const failure = rejected.set('bad', Symbol())
    rejected.close()
    await expect(failure).rejects.toMatchObject({ name: 'DataCloneError' })
    expect(close).toHaveBeenCalledTimes(2)
  } finally {
    close.mockRestore()
    sender.close()
    peer.close()
  }
})

test('local diagnostics omit values and preserve errors', async () => {
  const c = createCache({ name: crypto.randomUUID() })
  const tools = instrument({
    ...c,
    one() {
      return 1
    },
    bad() {
      throw Error('bad')
    },
    number: 3,
  })
  const { store } = tools
  await store.set('a', 'secret')
  await expect(store.set('x', undefined)).rejects.toThrow()
  expect(store.one()).toBe(1)
  expect(store.number).toBe(3)
  expect(() => store.bad()).toThrow()
  expect(tools.stats()).toMatchObject({ calls: 4, errors: 2 })
  expect(JSON.stringify(tools.stats())).not.toContain('secret')
  tools.reset()
  expect(tools.stats().calls).toBe(0)
  await tools.estimate()
  store.close()
})
