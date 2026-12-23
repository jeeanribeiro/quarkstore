import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest'
import { database, table } from '../packages/db/src/index'
import { createSync, type Conflict, type Remote } from '../packages/sync/src/index'
import { createSyncServer as createPostgresServer } from '../packages/sync/src/postgres'
import { createSyncServer, type Principal, type ServerOptions } from '../packages/sync/src/server'

type Task = { id: string; title: string; project: number; members?: string[] }
const clean: (() => unknown)[] = []
afterEach(async () => {
  for (const close of clean.splice(0).reverse()) await close()
})
type Options = Omit<ServerOptions, 'file'>
let postgres: PGlite | undefined,
  schemas = 0,
  next = 0
afterAll(() => postgres?.close())
// Each call opens one storage. More than one server can use it.
const storages = {
  sqlite: async () => {
    const dir = mkdtempSync(join(process.cwd(), '.sync-test-'))
    clean.push(() => rmSync(dir, { recursive: true, force: true }))
    return async (options: Options) => createSyncServer({ file: join(dir, 'data.sqlite'), ...options })
  },
  postgres: async () => {
    const pool = (postgres ??= new PGlite())
    const schema = 'space' + schemas++
    return (options: Options) => createPostgresServer({ pool, schema, ...options })
  },
}

describe.each(Object.keys(storages) as (keyof typeof storages)[])('%s', (kind) => {
  // `projects` can change at any time, like a team where people come and go.
  async function setup(
    options: Partial<Options> = {},
    serve?: Awaited<ReturnType<(typeof storages)[typeof kind]>>,
  ) {
    const projects: Record<string, number[]> = { ana: [1, 2], bia: [2], root: [1, 2, 3] }
    serve ??= await storages[kind]()
    const server = await serve({
      authorize: (id): Principal => ({
        id,
        role: 'owner',
        read: { project: projects[id] ?? [], members: [id] },
      }),
      tables: { tasks: { read: ['project', 'members'] }, notes: {} },
      ...options,
    })
    clean.push(() => server.close())
    const endpoint = await server.listen()
    const call = async (user: string, action: string, body: unknown = {}) => {
      const response = await fetch(endpoint + '/v1?workspace=team&action=' + action, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + user },
        body: JSON.stringify(body),
      })
      return { status: response.status, ...(await response.json()) }
    }
    // Writes straight to the server, like another device.
    const put = async (user: string, value: Task | null, revision = 0, key = value!.id) => {
      const operations = [{ id: 'op' + next++, table: 'tasks', key, value, revision }]
      const { results } = await call(user, 'push', { operations })
      return results[0] as { remote: Remote; conflict?: boolean; refused?: string }
    }
    const pull = async (user: string, cursor = 0) =>
      ((await call(user, 'pull', { cursor })).changes as Remote[]).map((c) => [
        c.key,
        c.value?.title ?? null,
      ])
    function device(user: string, config: object = {}) {
      const db = database(crypto.randomUUID(), {
        version: 1,
        tables: { tasks: table<Task>().primaryKey('id'), notes: table<Task>().primaryKey('id') },
      })
      const sync = createSync(db, {
        endpoint,
        workspace: 'team',
        tables: ['tasks', 'notes'],
        automatic: false,
        token: () => user,
        ...config,
      })
      clean.push(() => {
        sync.dispose()
        db.close()
      })
      const titles = async () => (await db.tasks.toArray()).map((t) => t.title)
      return { db, sync, titles }
    }
    return { projects, call, put, pull, device, endpoint, serve }
  }
  const task = (id: string, project: number, members?: string[]): Task => ({
    id,
    title: id + project,
    project,
    ...(members && { members }),
  })

  test('each user gets the rows of their projects and those shared with them', async () => {
    const { put, pull } = await setup()
    await put('root', task('a', 1))
    await put('root', task('b', 2))
    await put('root', task('c', 3))
    await put('root', task('d', 3, ['bia', 'leo']))
    expect(await pull('ana')).toEqual([
      ['a', 'a1'],
      ['b', 'b2'],
    ])
    expect(await pull('bia')).toEqual([
      ['b', 'b2'],
      ['d', 'd3'],
    ])
    expect(await pull('eve')).toEqual([])
  })

  test('a row that moves out of reach is removed, and nobody hears of rows they never had', async () => {
    const { put, pull, call } = await setup()
    const first = (await put('root', task('a', 1))).remote.revision
    const second = (await put('root', task('a', 3), first)).remote.revision
    // Ana had it. Bia never did, not even its key.
    expect(await pull('ana', first)).toEqual([['a', null]])
    expect(await pull('bia', 0)).toEqual([])
    const third = (await put('root', task('a', 2), second)).remote.revision
    expect(await pull('bia', 0)).toEqual([['a', 'a2']])
    await put('root', null, third, 'a')
    expect(await pull('bia', third)).toEqual([['a', null]])
    expect(await pull('eve')).toEqual([])
    // The cursor still moves past the rows that were left out.
    const { cursor, more } = await call('eve', 'pull', { cursor: 0 })
    expect(cursor).toBeGreaterThan(third)
    expect(more).toBe(false)
  })

  test('nobody can read, replace or delete a row by guessing its key', async () => {
    const { put, pull } = await setup()
    const { revision } = (await put('root', task('secret', 3))).remote
    for (const answer of [
      await put('bia', task('secret', 2)),
      await put('bia', task('secret', 2), revision),
      await put('bia', null, revision, 'secret'),
    ])
      expect(answer).toMatchObject({ refused: 'read', remote: { value: null, revision: 0 } })
    expect(await put('bia', task('new', 3))).toMatchObject({
      refused: 'write',
      remote: { value: null },
    })
    expect(await pull('root')).toEqual([['secret', 'secret3']])
  })

  test('a refused edit waits for review while the rest of the queue goes through', async () => {
    const seen = vi.fn()
    const { put, pull, device } = await setup({
      tables: {
        tasks: {
          read: ['project', 'members'],
          write: (change) => {
            seen(change)
            return change.value !== null && !change.value.title.includes('!')
          },
        },
      },
    })
    await put('root', task('a', 1))
    const { db, sync, titles } = device('ana', { tables: ['tasks'] })
    await sync.flush()
    await db.tasks.update('a', { title: 'loud!' })
    await db.tasks.put(task('b', 2))
    await sync.flush()
    expect(await pull('ana')).toEqual([
      ['a', 'a1'],
      ['b', 'b2'],
    ])
    expect(seen).toHaveBeenLastCalledWith({
      user: { id: 'ana', role: 'owner', read: { project: [1, 2], members: ['ana'] } },
      table: 'tasks',
      key: 'b',
      value: task('b', 2),
      current: null,
    })
    const [conflict] = await sync.conflicts()
    expect(conflict).toMatchObject({
      refused: 'write',
      fields: [],
      base: task('a', 1),
      local: { title: 'loud!' },
      remote: { value: task('a', 1) },
    } satisfies Partial<Record<keyof Conflict, unknown>>)
    expect(sync.getStatus()).toMatchObject({ state: 'ready', pending: 0, conflicts: 1 })
    // Another edit of the row is a new attempt.
    await db.tasks.update('a', { title: 'quiet' })
    await sync.flush()
    expect(await sync.conflicts()).toEqual([])
    expect(await pull('ana')).toContainEqual(['a', 'quiet'])
    // Giving up brings the version of the server back.
    await db.tasks.delete('a')
    await sync.flush()
    expect(await titles()).toEqual(['b2'])
    const [refusal] = await sync.conflicts()
    expect(refusal.local).toBeNull()
    await sync.resolve(refusal, 'remote')
    expect(await titles()).toEqual(['quiet', 'b2'])
    await sync.flush()
    expect(sync.getStatus()).toMatchObject({ pending: 0, conflicts: 0 })
  })

  test('joining a project fetches only its rows and leaving it removes them', async () => {
    const { projects, put, device, call } = await setup()
    for (let i = 0; i < 30; i++) await put('root', task('two' + i, 2))
    for (let i = 0; i < 3; i++) await put('root', task('three' + i, 3))
    const { db, sync, titles } = device('bia')
    await sync.flush()
    expect(await titles()).toHaveLength(30)
    projects.bia = [2, 3]
    await sync.flush()
    expect(await titles()).toHaveLength(33)
    expect(sync.getStatus().received).toBe(33)
    // Nothing is left to fetch in the next cycle.
    await sync.flush()
    expect(sync.getStatus().received).toBe(33)
    projects.bia = [3]
    await sync.flush()
    expect((await titles()).sort()).toEqual(['three03', 'three13', 'three23'])
    // Rows that were removed come back when the access does.
    projects.bia = [2, 3]
    await sync.flush()
    expect(await titles()).toHaveLength(33)
    // The list of additions is a filter, never a way to get more than allowed.
    projects.bia = [2]
    expect((await call('bia', 'pull', { cursor: 0, only: { project: [3] } })).changes).toEqual([])
    expect((await call('bia', 'pull', { only: { project: 3 } })).status).toBe(400)
    await sync.flush()
    expect(await db.tasks.count()).toBe(30)
  })

  test('work on rows that went out of reach is kept until the person decides', async () => {
    const { projects, put, device } = await setup()
    await put('root', task('a', 2))
    await put('root', task('b', 2))
    await put('root', task('c', 2))
    const { db, sync, titles } = device('bia')
    await sync.flush()
    // An open conflict, a pending edit and an untouched row.
    const { revision } = (await put('root', { ...task('a', 2), title: 'theirs' }, 1)).remote
    await db.tasks.update('a', { title: 'mine' })
    await sync.flush()
    expect(await sync.conflicts()).toHaveLength(1)
    await db.tasks.update('b', { title: 'offline' })
    projects.bia = []
    await sync.flush()
    expect((await titles()).sort()).toEqual(['mine', 'offline'])
    const conflicts = await sync.conflicts()
    expect(conflicts.map((c) => [c.remote.key, c.remote.value, c.refused])).toEqual([
      ['a', null, undefined],
      ['b', null, 'read'],
    ])
    for (const conflict of conflicts) await sync.resolve(conflict, 'remote')
    await sync.flush()
    expect(await titles()).toEqual([])
    expect(sync.getStatus()).toMatchObject({ pending: 0, conflicts: 0 })
    projects.bia = [2]
    await sync.flush()
    expect((await titles()).sort()).toEqual(['b2', 'c2', 'theirs'])
    expect(revision).toBeGreaterThan(3)
  })

  test('an interrupted change of access starts over', async () => {
    const { projects, put, device } = await setup()
    for (let i = 0; i < 5; i++) await put('root', task('three' + i, 3))
    let fail = false
    const flaky: typeof fetch = async (url, init) => {
      if (fail && String(init?.body).includes('"only"')) throw Error('offline')
      return fetch(url, init)
    }
    const { sync, titles } = device('bia', { fetch: flaky })
    await sync.flush()
    projects.bia = [3]
    fail = true
    await expect(sync.flush()).rejects.toThrow('offline')
    expect(await titles()).toEqual([])
    fail = false
    await sync.flush()
    expect(await titles()).toHaveLength(5)
  })

  test('new rules on the server apply to devices that already have rows', async () => {
    const open = await setup({ tables: undefined })
    await open.put('root', task('a', 1))
    await open.put('root', task('b', 2))
    const { sync, titles } = open.device('bia', {
      fetch: (url: string, init: RequestInit) => fetch(target + url.slice(url.indexOf('/v1')), init),
    })
    let target = open.endpoint
    await sync.flush()
    expect(await titles()).toEqual(['a1', 'b2'])
    // The same rows behind a server with a rule.
    target = (await setup({}, open.serve)).endpoint
    await sync.flush()
    expect(await titles()).toEqual(['b2'])
    // Without the rule everything is visible again.
    target = open.endpoint
    await sync.flush()
    expect(await titles()).toEqual(['a1', 'b2'])
  })

  test('a row that moves to another project comes back to someone who joins that one', async () => {
    const { projects, put, device } = await setup()
    const { revision } = (await put('root', task('a', 2))).remote
    await put('root', task('b', 3))
    const { sync, titles } = device('bia')
    await sync.flush()
    await put('root', task('a', 3), revision)
    await sync.flush()
    expect(await titles()).toEqual([])
    projects.bia = [2, 3]
    await sync.flush()
    expect(await titles()).toEqual(['a3', 'b3'])
  })

  test('access that goes away and comes back while the connection is lost leaves nothing out', async () => {
    const { projects, put, device, serve } = await setup()
    const { endpoint: open } = await setup({ tables: undefined }, serve)
    await put('root', task('a', 1))
    await put('root', task('b', 2))
    let offline = false,
      target = ''
    const { sync, titles } = device('ana', {
      fetch: async (url: string, init: RequestInit) => {
        if (offline && !url.includes('action=session')) throw Error('offline')
        return fetch(target + url.slice(target ? url.indexOf('/v1') : 0), init)
      },
    })
    await sync.flush()
    // The device removes the rows and cannot finish. Their values are not new to it later.
    projects.ana = [2]
    offline = true
    await expect(sync.flush()).rejects.toThrow('offline')
    expect(await titles()).toEqual(['b2'])
    projects.ana = [1, 2]
    offline = false
    await sync.flush()
    expect(await titles()).toEqual(['a1', 'b2'])
    // The same when the server has no rules for a while.
    target = open
    projects.ana = [2]
    await sync.flush()
    expect(await titles()).toEqual(['a1', 'b2'])
    target = ''
    offline = true
    await expect(sync.flush()).rejects.toThrow('offline')
    expect(await titles()).toEqual(['b2'])
    target = open
    offline = false
    await sync.flush()
    expect(await titles()).toEqual(['a1', 'b2'])
  })

  test('access that changes in the middle of a synchronization is followed', async () => {
    const { projects, put, device } = await setup()
    await put('root', task('a', 2))
    let away = false,
      turns = 0
    const { sync, titles } = device('bia', {
      fetch: async (url: string, init: RequestInit) => {
        if (turns) projects.bia = [2, 10 + turns++]
        if (!away || !url.includes('action=pull')) return fetch(url, init)
        // The membership is missing for one request, for example while it is saved again.
        away = false
        projects.bia = []
        const response = await fetch(url, init)
        projects.bia = [2]
        return response
      },
    })
    await sync.flush()
    await put('root', task('b', 2))
    away = true
    await sync.flush()
    expect(away).toBe(false)
    expect(await titles()).toEqual(['a2', 'b2'])
    // The order of the values and repeated ones do not matter.
    projects.bia = [2, 2]
    await sync.flush()
    expect(sync.getStatus().received).toBe(2)
    // An access that is never the same twice is reported instead of tried forever.
    turns = 1
    await expect(sync.flush()).rejects.toThrow('access')
    expect(turns).toBeLessThan(30)
    turns = 0
    projects.bia = [2]
    await sync.flush()
    expect(await titles()).toEqual(['a2', 'b2'])
  })

  test('an authorize that never answers the same is reported', async () => {
    let calls = 0
    const { device } = await setup({
      authorize: (id): Principal => ({ id, role: 'owner', read: { project: [calls++] } }),
    })
    const { db, sync } = device('ana')
    await db.tasks.put(task('a', 1))
    await expect(sync.flush()).rejects.toThrow('changes in every request')
    expect(sync.getStatus()).toMatchObject({ state: 'error', pending: 1 })
    expect(await db.tasks.get('a')).toEqual(task('a', 1))
  })

  test('a batch that another access decided is sent again', async () => {
    const { projects, put, pull, device } = await setup()
    await put('root', task('taken', 1))
    let more = true
    const pushes: unknown[] = []
    const { db, sync, titles } = device('bia', {
      fetch: async (url: string, init: RequestInit) => {
        const push = url.includes('action=push')
        if (push && more) projects.bia = [1, 2]
        const response = await fetch(url, init)
        projects.bia = [2]
        if (push) {
          more = false
          pushes.push(await response.clone().json())
        }
        return response
      },
    })
    await db.tasks.bulkPut([task('new', 1), { ...task('taken', 2), title: 'mine' }])
    await sync.flush()
    expect(pushes).toMatchObject([
      { results: [{ remote: { value: task('new', 1) } }, { remote: { value: task('taken', 1) } }] },
      { results: [{ remote: { value: null } }, { remote: { value: null }, refused: 'read' }] },
    ])
    // The server keeps the row that it accepted, and the device keeps nothing that it cannot read.
    expect(await pull('root')).toEqual([
      ['taken', 'taken1'],
      ['new', 'new1'],
    ])
    expect(await titles()).toEqual(['mine'])
    expect((await sync.conflicts()).map((c) => [c.remote.key, c.remote.value, c.refused])).toEqual([
      ['taken', null, 'read'],
    ])
    expect(sync.getStatus()).toMatchObject({ pending: 0, conflicts: 1 })
  })
  test('rules that are added later also remove the rows that changed before them', async () => {
    const open = await setup({ tables: undefined })
    const revision: Record<string, number> = {}
    for (const id of ['clash', 'deleted', 'edited', 'kept', 'moved'])
      revision[id] = (await open.put('root', task(id, 2))).remote.revision
    let target = open.endpoint
    const { db, sync, titles } = open.device('bia', {
      fetch: (url: string, init: RequestInit) => fetch(target + url.slice(url.indexOf('/v1')), init),
    })
    await sync.flush()
    const clash = { ...task('clash', 2), title: 'theirs' }
    revision.clash = (await open.put('root', clash, revision.clash)).remote.revision
    await db.tasks.update('clash', { title: 'mine' })
    await sync.flush()
    expect(await sync.conflicts()).toHaveLength(1)
    // Nobody recorded who could read these rows before.
    for (const id of ['clash', 'edited', 'moved']) await open.put('root', task(id, 3), revision[id])
    await open.put('root', null, revision.deleted, 'deleted')
    await db.tasks.update('edited', { title: 'offline' })
    target = (await setup({}, open.serve)).endpoint
    await sync.flush()
    expect((await titles()).sort()).toEqual(['kept2', 'mine', 'offline'])
    expect((await sync.conflicts()).map((c) => [c.remote.key, c.remote.value, c.refused])).toEqual([
      ['clash', null, undefined],
      ['edited', null, 'read'],
    ])
    await sync.flush()
    expect(sync.getStatus()).toMatchObject({ pending: 0, conflicts: 2 })
  })

  test('rows that change while a server runs without its rules still leave', async () => {
    const serve = await storages[kind]()
    const strict = await setup({}, serve)
    const revision: Record<string, number> = {}
    for (const id of ['kept', 'moved', 'swapped'])
      revision[id] = (await strict.put('root', task(id, 2, ['root']))).remote.revision
    let target = strict.endpoint
    const { sync, titles } = strict.device('bia', {
      fetch: (url: string, init: RequestInit) => fetch(target + url.slice(url.indexOf('/v1')), init),
    })
    await sync.flush()
    expect(await titles()).toEqual(['kept2', 'moved2', 'swapped2'])
    // Somebody starts the server without the rules, or with another one, and corrects it later.
    const open = await setup({ tables: { tasks: {}, notes: {} } }, serve)
    await open.put('root', task('moved', 3), revision.moved)
    const other = await setup({ tables: { tasks: { read: 'members' }, notes: {} } }, serve)
    await other.put('root', task('swapped', 3, ['root']), revision.swapped)
    const again = await setup({}, serve)
    target = again.endpoint
    // Her access is the one from before, so nothing tells the device to compare its rows.
    await sync.flush()
    expect(await titles()).toEqual(['kept2'])
    expect(await again.pull('eve')).toEqual([])
  })
  test('a first download that stops continues where it was', async () => {
    const { put, device } = await setup({ maxPullRows: 2 })
    for (let i = 0; i < 6; i++) await put('root', task('t' + i, 2))
    let left = 2
    const { sync, titles } = device('bia', {
      fetch: async (url: string, init: RequestInit) => {
        if (url.includes('action=pull') && !left--) throw Error('offline')
        return fetch(url, init)
      },
    })
    await expect(sync.flush()).rejects.toThrow('offline')
    expect(await titles()).toHaveLength(4)
    await sync.flush()
    expect(await titles()).toHaveLength(6)
    expect(sync.getStatus().received).toBe(6)
  })

  test('an edit made while the refusal of the one before travels is sent', async () => {
    let fixed = false
    const { device, pull } = await setup({
      tables: { tasks: { write: ({ value }) => !value?.title.includes('!') } },
    })
    const { db, sync } = device('ana', {
      tables: ['tasks'],
      fetch: async (url: string, init: RequestInit) => {
        const response = await fetch(url, init)
        if (url.includes('action=push') && !fixed) {
          fixed = true
          await db.tasks.update('a', { title: 'quiet' })
        }
        return response
      },
    })
    await db.tasks.put({ ...task('a', 1), title: 'loud!' })
    await sync.flush()
    expect(await sync.conflicts()).toEqual([])
    expect(await pull('ana')).toEqual([['a', 'quiet']])
    expect(sync.getStatus()).toMatchObject({ pending: 0, conflicts: 0 })
  })

  test('a server with rules asks older clients to update', async () => {
    const ruled = await setup()
    // Version 1.1.0 sends nothing. It would keep rows after losing access and stop at a refusal.
    expect(await ruled.call('ana', 'session')).toMatchObject({
      status: 426,
      message: 'This server needs version 2 of the client',
    })
    expect(await ruled.call('ana', 'session', { version: 2 })).toMatchObject({
      status: 200,
      access: { id: expect.any(String), grants: { project: [1, 2], members: ['ana'] } },
    })
    const write = await setup({ tables: { tasks: { write: () => true } } })
    expect((await write.call('ana', 'session')).status).toBe(426)
    for (const tables of [undefined, { tasks: {} }]) {
      const open = await setup({ tables })
      expect((await open.call('ana', 'session')).status).toBe(200)
    }
  })

  test('numbers that JavaScript cannot tell apart never match a rule', async () => {
    const { projects, put, pull } = await setup()
    projects.root = [2 ** 53, 2 ** 53 - 1]
    expect(await put('root', task('a', 2 ** 53))).toMatchObject({ refused: 'write' })
    await put('root', task('b', 2 ** 53 - 1))
    expect(await pull('root')).toEqual([['b', 'b9007199254740991']])
  })

  test('the values that a rule remembers count as storage', async () => {
    const { put, call } = await setup({ maxStorage: 20000 })
    const members = (n: number) => [...Array(100).keys()].map((i) => 'person ' + (n * 100 + i))
    let revision = 0,
      n = 0
    for (; n < 20; n++) {
      const answer = await put('root', task('a', 1, members(n)), revision).catch(() => undefined)
      if (!answer) break
      ;({ revision } = answer.remote)
    }
    // Each version is small, and the server also keeps who could read the ones before.
    expect(n).toBeGreaterThan(10)
    expect(n).toBeLessThan(20)
    const { bytes } = await call('root', 'metrics')
    expect(bytes).toBeGreaterThan(15000)
    expect(bytes).toBeLessThanOrEqual(20000)
  })

  test('a key that is too long is left alone on the device', async () => {
    const { device, pull } = await setup()
    const { db, sync } = device('ana')
    await db.tasks.bulkPut(['a', 'k'.repeat(3000), 'z'].map((id) => ({ ...task('t', 1), id })))
    await expect(sync.flush()).rejects.toThrow('(413): The key of a row is too long')
    expect((await pull('ana')).map(([key]) => key)).toEqual(['a', 'z'])
    expect(sync.getStatus()).toMatchObject({ pending: 1, conflicts: 0 })
  })

  test('rows of a table that the server no longer lists stay on it', async () => {
    const serve = await storages[kind]()
    const open = await setup({ tables: undefined }, serve)
    await open.put('ana', task('a', 1))
    const operations = [{ id: 'log', table: 'logs', key: 'l', value: { id: 'l' }, revision: 0 }]
    expect((await open.call('ana', 'push', { operations })).status).toBe(200)
    expect((await open.call('ana', 'pull')).changes).toHaveLength(2)
    const { call, pull } = await setup({ tables: { tasks: {} } }, serve)
    expect(await pull('ana')).toEqual([['a', 'a1']])
    expect(await call('ana', 'pull')).toMatchObject({ more: false })
    expect((await call('ana', 'push', { operations: [{ ...operations[0], id: 'log2' }] })).status).toBe(
      409,
    )
  })

  test('an edit of a table that the server does not know yet waits without blocking others', async () => {
    const tables: Record<string, object> = { tasks: { read: 'project' } }
    const { device, call } = await setup({ tables })
    const { db, sync } = device('ana')
    await db.notes.put(task('n', 1))
    await db.tasks.put(task('a', 1))
    await expect(sync.flush()).rejects.toMatchObject({ status: 409 })
    expect((await call('ana', 'pull')).changes).toHaveLength(1)
    expect(sync.getStatus()).toMatchObject({ pending: 1, conflicts: 0 })
  })
})
