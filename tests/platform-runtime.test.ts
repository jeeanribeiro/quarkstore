import { expect, test, vi } from 'vitest'
import { get } from 'svelte/store'
import * as vue from '../packages/vue/src/index'
import * as svelte from '../packages/svelte/src/index'
import { database, table } from '../packages/db/src/index'

test('server rendering does not open a database or subscribe to sync', () => {
  const db = database('ssr', { version: 1, tables: { rows: table<{ id: number }>().primaryKey('id') } })
  const open = vi.spyOn(db, 'open')
  const status = { getStatus: () => 'offline', subscribe: vi.fn(() => () => {}) }
  expect(get(svelte.createQuery(db.rows))).toEqual({ data: [], loading: true })
  expect(get(svelte.createSyncStatus(status))).toBe('offline')
  const q = vue.useQuery(db.rows)
  expect(q.data.value).toEqual([])
  expect(q.loading.value).toBe(true)
  expect(vue.useSyncStatus(status).value).toBe('offline')
  expect(status.subscribe).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
})

test('CLI honors environment, limits demo access and routes backup and restore', async () => {
  const close = vi.fn(async () => {})
  const backup = vi.fn(),
    restore = vi.fn(),
    listen = vi.fn(async () => 'local')
  const create = vi.fn((_options: any) => ({ backup, close, listen }))
  const callbacks = new Map<string, () => void>()
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const original = process.argv
  const once = process.once.bind(process)
  const signals = vi.spyOn(process, 'once').mockImplementation(((event: string, fn: () => void) => {
    if (event !== 'SIGTERM' && event !== 'SIGINT') return once(event, fn)
    callbacks.set(event, fn)
    return process
  }) as typeof process.once)
  const demo = { token: 'temporary', authorize: vi.fn() }
  vi.doMock('../packages/sync/src/server.js', () => ({
    createSyncServer: create,
    demoCredentials: () => demo,
    restoreBackup: restore,
  }))
  const run = async (mode?: string) => {
    vi.resetModules()
    process.argv = ['node', 'quark-sync', ...(mode ? [mode, 'snapshot.db'] : [])]
    await import('../packages/sync/src/cli')
  }
  try {
    for (const key of ['HOST', 'PORT', 'QUARK_DB', 'QUARK_WORKSPACE', 'QUARK_TOKEN'])
      vi.stubEnv(key, undefined)
    await run()
    expect(create).toHaveBeenCalledWith({ file: 'quark.sqlite', authorize: demo.authorize })
    expect(listen).toHaveBeenCalledWith(8787, '127.0.0.1')
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/loopback/), 'temporary')
    callbacks.get('SIGINT')!()
    expect(close).toHaveBeenCalledOnce()
    vi.stubEnv('HOST', '0.0.0.0')
    await expect(run()).rejects.toThrow('QUARK_TOKEN')
    expect(create).toHaveBeenCalledOnce()
    vi.stubEnv('QUARK_TOKEN', 'configured')
    vi.stubEnv('QUARK_WORKSPACE', 'private')
    vi.stubEnv('QUARK_DB', 'data.db')
    vi.stubEnv('PORT', '9000')
    await run()
    expect(listen).toHaveBeenCalledWith(9000, '0.0.0.0')
    const { authorize } = create.mock.calls[1][0]
    expect(authorize('wrong', 'private')).toBeUndefined()
    expect(authorize('configured', 'demo')).toBeUndefined()
    expect(authorize('configured', 'private')).toEqual({ id: 'owner', role: 'owner' })
    expect(JSON.stringify(log.mock.calls)).not.toContain('configured')
    callbacks.get('SIGTERM')!()
    await run('backup')
    expect(backup).toHaveBeenCalledWith('snapshot.db')
    expect(close).toHaveBeenCalledTimes(3)
    await run('restore')
    expect(restore).toHaveBeenCalledWith('snapshot.db', 'data.db')
    expect(listen).toHaveBeenCalledTimes(2)
  } finally {
    signals.mockRestore()
    log.mockRestore()
    vi.unstubAllEnvs()
    process.argv = original
    vi.doUnmock('../packages/sync/src/server.js')
    vi.resetModules()
  }
})
