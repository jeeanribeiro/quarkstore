import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { PGlite } from '@electric-sql/pglite'
import { citext } from '@electric-sql/pglite/contrib/citext'
import { afterAll, afterEach, expect, test, vi } from 'vitest'
import { database, table } from '../packages/db/src/index'
import { createSync, type Remote } from '../packages/sync/src/index'
import {
  createSyncServer,
  disconnect,
  schema,
  type Driver,
  type ServerOptions,
} from '../packages/sync/src/postgres'

const pg = new PGlite({ extensions: { citext } })
afterAll(() => pg.close())
const clean: (() => unknown)[] = []
afterEach(async () => {
  for (const close of clean.splice(0).reverse()) await close()
})

type Task = {
  id: string
  title: string
  project: number | null
  due?: string | null
  labels?: string[] | null
  position?: number
}
type Note = { id: string; task: string; text: string }
let count = 0,
  next = 0
// The tables of a company, in a schema of their own for each test.
async function company() {
  const name = 'app' + count++
  await pg.exec(`
    CREATE SCHEMA ${name};
    CREATE TABLE ${name}.tasks(
      id text PRIMARY KEY, team_id int NOT NULL, title text NOT NULL CHECK (title <> ''), project_id int,
      due timestamptz, labels text[], position int NOT NULL DEFAULT 7, salary numeric DEFAULT 1000,
      slug text GENERATED ALWAYS AS (lower(title)) STORED, UNIQUE (team_id, title));
    CREATE TABLE ${name}.notes(
      id text PRIMARY KEY, team_id int NOT NULL, task_id text NOT NULL REFERENCES ${name}.tasks ON DELETE CASCADE,
      body text NOT NULL);`)
  const tables = {
    tasks: {
      from: name + '.tasks',
      workspace: 'team_id',
      columns: {
        id: 'id',
        title: 'title',
        project: 'project_id',
        due: 'due',
        labels: 'labels',
        position: 'position',
        slug: 'slug',
      },
    },
    notes: {
      from: name + '.notes',
      workspace: 'team_id',
      columns: { id: 'id', task: 'task_id', text: 'body' },
    },
  } satisfies ServerOptions['tables']
  const sql = async (text: string) => (await pg.query<any>(text.replaceAll('app.', name + '.'))).rows
  return { name, tables, sql, schema: name + '_sync' }
}
const databaseName = async () =>
  (await pg.query<{ name: string }>('SELECT quote_ident(current_database()) AS name')).rows[0].name
async function serve(options: Partial<ServerOptions> & { schema: string }) {
  const server = await createSyncServer({
    pool: pg,
    authorize: (id) => ({ id, role: 'owner', read: { project: id === 'ana' ? [1] : [1, 2] } }),
    ...options,
  })
  clean.push(() => server.close())
  const endpoint = 'http://local'
  // The handler for frameworks takes the place of a network.
  const http = ((url: string, init: RequestInit) =>
    server.fetch(new Request(url, init))) as typeof fetch
  const call = async (action: string, body: unknown = {}, user = 'bia', workspace = '1') => {
    const response = await http(endpoint + '/v1?workspace=' + workspace + '&action=' + action, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + user },
      body: JSON.stringify(body),
    })
    return { status: response.status, ...(await response.json()) }
  }
  const push = async (...operations: [string, string, object | null, number?][]) => {
    const { results } = await call('push', {
      operations: operations.map(([table, key, value, revision = 0]) => ({
        id: 'op' + next++,
        table,
        key,
        value: value && { id: key, ...value },
        revision,
      })),
    })
    return results as { remote: Remote; conflict?: boolean; refused?: string; again?: boolean }[]
  }
  const pull = async (cursor = 0, user = 'bia', workspace = '1') =>
    (await call('pull', { cursor }, user, workspace)).changes as Remote[]
  function device(user = 'bia', config: object = {}) {
    const db = database(crypto.randomUUID(), {
      version: 1,
      tables: { tasks: table<Task>().primaryKey('id'), notes: table<Note>().primaryKey('id') },
    })
    const sync = createSync(db, {
      endpoint,
      workspace: '1',
      tables: ['tasks', 'notes'],
      automatic: false,
      token: () => user,
      fetch: http,
      ...config,
    })
    clean.push(() => {
      sync.dispose()
      db.close()
    })
    return { db, sync }
  }
  return { ...server, call, push, pull, device, http }
}

test('rows of an existing table reach devices without the columns that were left out', async () => {
  const { tables, sql, schema } = await company()
  await sql(`INSERT INTO app.tasks(id, team_id, title, project_id, due, labels) VALUES
    ('a', 1, 'First', 1, '2026-12-22 10:00-03', '{x,y}'), ('b', 2, 'Other team', 1, NULL, NULL)`)
  const { device, pull } = await serve({ schema, tables })
  const { db, sync } = device()
  await sync.flush()
  expect(await db.tasks.toArray()).toEqual([
    {
      id: 'a',
      title: 'First',
      project: 1,
      due: '2026-12-22T13:00:00+00:00',
      labels: ['x', 'y'],
      position: 7,
      slug: 'first',
    },
  ])
  expect(JSON.stringify(await pull())).not.toContain('salary')
  expect((await pull(0, 'bia', '2')).map((c) => c.key)).toEqual(['b'])
})

test('writes of other programs reach devices, whatever statement they use', async () => {
  const { tables, sql, schema } = await company()
  const { device, pull } = await serve({ schema, tables })
  const { db, sync } = device()
  const ids = async () => {
    await sync.flush()
    return (await db.tasks.toArray()).map((t) => t.id + ':' + t.title)
  }
  await sql(
    `INSERT INTO app.tasks(id, team_id, title) SELECT 't' || i, 1, 'Task ' || i FROM generate_series(1, 3) i`,
  )
  expect(await ids()).toEqual(['t1:Task 1', 't2:Task 2', 't3:Task 3'])
  await sql(`UPDATE app.tasks SET title = 'Renamed' WHERE id = 't2'`)
  await sql(`UPDATE app.tasks SET id = 't9' WHERE id = 't3'`)
  await sql(`DELETE FROM app.tasks WHERE id = 't1'`)
  expect(await ids()).toEqual(['t2:Renamed', 't9:Task 3'])
  // A row that changes teams leaves one workspace and enters the other.
  await sql(`UPDATE app.tasks SET team_id = 2 WHERE id = 't9'`)
  expect(await ids()).toEqual(['t2:Renamed'])
  expect((await pull(0, 'bia', '2')).map((c) => c.key)).toEqual(['t9'])
  // Changes in columns that devices do not get are not sent.
  const before = (await pull()).at(-1)!.revision
  await sql(`UPDATE app.tasks SET salary = 5`)
  expect(await pull(before)).toEqual([])
  // A transaction that fails leaves nothing behind.
  await expect(
    pg.exec(`BEGIN; DELETE FROM ${tables.tasks.from}; SELECT 1/0; COMMIT;`),
  ).rejects.toThrow()
  await pg.exec('ROLLBACK')
  expect(await ids()).toEqual(['t2:Renamed'])
  await sql(`TRUNCATE app.tasks CASCADE`)
  expect(await ids()).toEqual([])
})

test('edits of a device reach the table, and what the database adds comes back at once', async () => {
  const { tables, sql, schema } = await company()
  const { device } = await serve({ schema, tables })
  const { db, sync } = device()
  await db.tasks.put({ id: 'a', title: 'Hello', project: 2, due: '2026-12-22T10:00:00.000Z' })
  await sync.flush()
  expect(await sql('SELECT * FROM app.tasks')).toMatchObject([
    { id: 'a', team_id: 1, title: 'Hello', project_id: 2, position: 7, salary: '1000', slug: 'hello' },
  ])
  const stored = {
    id: 'a',
    title: 'Hello',
    project: 2,
    due: '2026-12-22T10:00:00+00:00',
    labels: null,
    position: 7,
    slug: 'hello',
  }
  expect(await db.tasks.get('a')).toEqual(stored)
  // The reply already had it. Nothing was downloaded.
  expect(sync.getStatus()).toMatchObject({ received: 0, pending: 0, conflicts: 0 })
  await sql(`UPDATE app.tasks SET salary = 9`)
  await db.tasks.update('a', { title: 'Bye', labels: ['x'] })
  await sync.flush()
  expect(await db.tasks.get('a')).toEqual({ ...stored, title: 'Bye', labels: ['x'], slug: 'bye' })
  expect(await sql('SELECT title, salary, labels FROM app.tasks')).toEqual([
    { title: 'Bye', salary: '9', labels: ['x'] },
  ])
  // An edit that the database stores as the same row is still confirmed.
  await db.tasks.update('a', { due: '2026-12-22T07:00:00-03:00' })
  await sync.flush()
  expect(await db.tasks.get('a')).toMatchObject({ due: stored.due })
  await db.tasks.delete('a')
  await sync.flush()
  expect(await sql('SELECT * FROM app.tasks')).toEqual([])
  expect(sync.getStatus()).toMatchObject({ pending: 0, conflicts: 0 })
})

test('an edit made while the reply travels keeps what the database added', async () => {
  const { tables, schema } = await company()
  const { device, http } = await serve({ schema, tables })
  const { db, sync } = device('bia', {
    fetch: async (url: string, init: RequestInit) => {
      const response = await http(url, init)
      if (url.includes('push')) await db.tasks.update('a', { project: 1 })
      return response
    },
  })
  await db.tasks.put({ id: 'a', title: 'Hello', project: 2 })
  await sync.flush()
  expect(await db.tasks.get('a')).toMatchObject({
    title: 'Hello',
    project: 1,
    position: 7,
    slug: 'hello',
  })
  expect(sync.getStatus()).toMatchObject({ pending: 0, conflicts: 0 })
})

test('an edit on a device merges with a change that a program made to other columns', async () => {
  const { tables, sql, schema } = await company()
  await sql(`INSERT INTO app.tasks(id, team_id, title, project_id) VALUES ('a', 1, 'First', 1)`)
  const { device } = await serve({ schema, tables })
  const { db, sync } = device()
  await sync.flush()
  await sql(`UPDATE app.tasks SET project_id = 2`)
  await db.tasks.update('a', { title: 'Mine' })
  await sync.flush()
  expect(await sql('SELECT title, project_id FROM app.tasks')).toEqual([
    { title: 'Mine', project_id: 2 },
  ])
  await sql(`UPDATE app.tasks SET title = 'Theirs'`)
  await db.tasks.update('a', { title: 'Ours' })
  await sync.flush()
  expect(await sync.conflicts()).toMatchObject([{ fields: ['title'], local: { title: 'Ours' } }])
})

test('what the database refuses waits for review and everything else goes through', async () => {
  const { tables, sql, schema, name } = await company()
  await pg.exec(`
    CREATE FUNCTION ${name}.guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.title = 'frozen' THEN RAISE EXCEPTION 'The month is closed'; END IF;
      IF NEW.title = 'skipped' THEN RETURN NULL; END IF;
      RETURN NEW;
    END $$;
    CREATE TRIGGER guard BEFORE INSERT OR UPDATE ON ${name}.tasks FOR EACH ROW EXECUTE FUNCTION ${name}.guard();
    INSERT INTO ${name}.tasks(id, team_id, title) VALUES ('taken', 1, 'Taken'), ('foreign', 2, 'Foreign');`)
  const { device, push } = await serve({ schema, tables })
  const answers = await push(
    ['tasks', 'ok', { title: 'Fine' }],
    ['tasks', 'unique', { title: 'Taken' }],
    ['tasks', 'check', { title: '' }],
    ['tasks', 'empty', {}],
    ['tasks', 'type', { title: 'Type', project: 'one' }],
    ['tasks', 'raise', { title: 'frozen' }],
    ['tasks', 'skip', { title: 'skipped' }],
    ['tasks', 'foreign', { title: 'Mine now' }],
    ['notes', 'orphan', { task: 'nobody', text: 'x' }],
    ['tasks', 'last', { title: 'Also fine' }],
  )
  expect(answers.map((a) => [a.remote.key, a.refused, a.again])).toEqual([
    ['ok', undefined, undefined],
    ['unique', 'tasks_team_id_title_key', true],
    ['check', 'tasks_title_check', undefined],
    ['empty', '23502', undefined],
    ['type', '22P02', undefined],
    ['raise', 'The month is closed', true],
    ['skip', 'ignored', undefined],
    ['foreign', 'tasks_pkey', true],
    ['orphan', 'notes_task_id_fkey', true],
    ['last', undefined, undefined],
  ])
  expect(
    (await sql(`SELECT id FROM app.tasks WHERE team_id = 1 ORDER BY id`)).map((r) => r.id),
  ).toEqual(['last', 'ok', 'taken'])
  const { db, sync } = device()
  await db.tasks.put({ id: 'mine', title: 'Taken', project: 1 })
  await db.tasks.put({ id: 'next', title: 'Next', project: 1 })
  await sync.flush()
  expect(await sync.conflicts()).toMatchObject([
    { refused: 'tasks_team_id_title_key', local: { id: 'mine' }, remote: { value: null } },
  ])
  // Fixing the row is enough to send it again.
  await db.tasks.update('mine', { title: 'Free' })
  await sync.flush()
  expect(await sync.conflicts()).toEqual([])
  expect(await sql(`SELECT title FROM app.tasks WHERE id IN ('mine', 'next') ORDER BY id`)).toEqual([
    { title: 'Free' },
    { title: 'Next' },
  ])
})

test('any error that a row causes refuses that row alone', async () => {
  const { tables, sql, schema } = await company()
  await sql(`CREATE FUNCTION app.guard() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.title = 'custom' THEN RAISE EXCEPTION 'The month is closed' USING ERRCODE = 'PT403'; END IF;
    IF NEW.title = 'feature' THEN RAISE EXCEPTION 'Not here' USING ERRCODE = 'feature_not_supported'; END IF;
    IF NEW.title = 'check' THEN RAISE EXCEPTION 'Too many tasks' USING ERRCODE = 'check_violation'; END IF;
    RETURN NEW; END $$`)
  await sql(`CREATE TRIGGER guard BEFORE INSERT ON app.tasks FOR EACH ROW EXECUTE FUNCTION app.guard()`)
  await sql(`INSERT INTO app.tasks(id, team_id, title) VALUES ('news', 1, 'News')`)
  const { device } = await serve({ schema, tables })
  const { db, sync } = device()
  // An index has no space for this title.
  const long = Array.from({ length: 9000 }, () => Math.random().toString(36)[2]).join('')
  const titles = { a: 'good', b: long, c: 'custom', d: 'feature', e: 'check', f: 'also good' }
  await db.tasks.bulkPut(Object.entries(titles).map(([id, title]) => ({ id, title, project: 1 })))
  await sync.flush()
  expect((await sync.conflicts()).map((c) => [c.remote.key, c.refused])).toEqual([
    ['b', '54000'],
    ['c', 'The month is closed'],
    ['d', 'Not here'],
    ['e', 'Too many tasks'],
  ])
  expect((await sql(`SELECT id FROM app.tasks ORDER BY id`)).map((r) => r.id)).toEqual([
    'a',
    'f',
    'news',
  ])
  expect(await db.tasks.get('news')).toBeDefined()
})

test('a row can refer to another one that the device sends later', async () => {
  const { tables, sql, schema } = await company()
  const { device, push } = await serve({ schema, tables })
  // Keys are sent in order, so every note leaves before its task.
  for (const batchSize of [1, 2, 50]) {
    const { db, sync } = device('bia', { batchSize })
    for (let i = 0; i < 3; i++) {
      await db.tasks.put({ id: `t${batchSize}${i}`, title: `T${batchSize}${i}`, project: 1 })
      await db.notes.put({ id: `n${batchSize}${i}`, task: `t${batchSize}${i}`, text: 'x' })
    }
    await sync.flush()
    expect(await sync.conflicts()).toEqual([])
    expect(sync.getStatus()).toMatchObject({ state: 'ready', pending: 0 })
    expect(
      await sql(`SELECT count(*)::int AS n FROM app.notes WHERE id LIKE 'n${batchSize}%'`),
    ).toEqual([{ n: 3 }])
  }
  // Without the task it is refused after all.
  const { db, sync } = device()
  await db.notes.put({ id: 'lonely', task: 'nobody', text: 'x' })
  await sync.flush()
  expect((await sync.conflicts()).map((c) => c.refused)).toEqual(['notes_task_id_fkey'])
  expect((await push(['tasks', 'z', { title: 'Z' }], ['tasks', 'z', null, 0]))[1].conflict).toBe(true)
})

test('an edit only sets the columns that it changed', async () => {
  const { name, schema, sql } = await company()
  await pg.exec(`
    CREATE TABLE ${name}.items(id int PRIMARY KEY, big bigint, amount numeric, extra jsonb, seen timestamptz,
      title text, touched int NOT NULL DEFAULT 0);
    CREATE FUNCTION ${name}.touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      NEW.touched = OLD.touched + 1; RETURN NEW; END $$;
    CREATE TRIGGER touch BEFORE UPDATE OF big, amount, extra, seen ON ${name}.items
      FOR EACH ROW EXECUTE FUNCTION ${name}.touch();
    INSERT INTO ${name}.items VALUES (1, 9007199254740993, 0.1234567890123456789, '{"b": 1, "a": 12345678901234567890}',
      '2026-12-22 10:00:00.123456Z', 'One')`)
  const { device, call, push } = await serve({
    schema,
    tables: {
      tasks: {
        from: name + '.items',
        workspace: { name: '1' },
        columns: ['id', 'big', 'amount', 'extra', 'seen', 'title', 'touched'],
      },
    },
  })
  const { db, sync } = device('bia', { tables: ['tasks'] })
  await sync.flush()
  const tasks = db.tasks as any
  await tasks.update(1, { title: 'Two' })
  await sync.flush()
  expect(
    await sql('SELECT big::text, amount::text, extra::text, seen::text, title, touched FROM app.items'),
  ).toEqual([
    {
      big: '9007199254740993',
      amount: '0.1234567890123456789',
      extra: '{"a": 12345678901234567890, "b": 1}',
      seen: expect.stringContaining('.123456'),
      title: 'Two',
      touched: 0,
    },
  ])
  // What the trigger of the table changed comes back.
  await tasks.update(1, { amount: 2 })
  await sync.flush()
  expect(await tasks.get(1)).toMatchObject({ amount: 2, title: 'Two', touched: 1 })
  const { extra: _, ...plain } = await tasks.get(1)
  await tasks.put(plain)
  await sync.flush()
  expect(await tasks.get(1)).toMatchObject({ extra: null, touched: 2 })
  // An edit that changes nothing is confirmed without touching the row.
  const { revision } = (await call('pull')).changes[0]
  const [same] = await push(['tasks', '1', null, 0])
  expect(same.remote.value).toBeNull()
  const again = await call('push', {
    operations: [{ id: 'same', table: 'tasks', key: 1, value: await tasks.get(1), revision }],
  })
  expect(again.results[0]).toMatchObject({
    remote: { revision: expect.any(Number), value: { touched: 2 } },
  })
  expect(again.results[0].remote.revision).toBeGreaterThan(revision)
  // A field without a column waits on the device, because the server can learn it later.
  await tasks.update(1, { color: 'red', later: null })
  await expect(sync.flush()).rejects.toThrow('Sync push failed (409): tasks has no column for color')
  expect(sync.getStatus()).toMatchObject({ pending: 1, conflicts: 0 })
  const { color: __, ...known } = await tasks.get(1)
  await tasks.put(known)
  await sync.flush()
  expect(sync.getStatus()).toMatchObject({ pending: 0, conflicts: 0 })
})

test('one batch can replace, move and nest rows that depend on each other', async () => {
  const { name, schema, sql } = await company()
  await pg.exec(`
    CREATE TABLE ${name}.lists(id text PRIMARY KEY, parent text REFERENCES ${name}.lists);
    CREATE TABLE ${name}.links(id text PRIMARY KEY, list text NOT NULL REFERENCES ${name}.lists ON DELETE CASCADE,
      label text, UNIQUE (list, label));
    INSERT INTO ${name}.lists VALUES ('old'), ('keep');
    INSERT INTO ${name}.links VALUES ('moved', 'old', 'x'), ('replaced', 'keep', 'y')`)
  const source = (from: string, columns: string[]) => ({
    from: name + '.' + from,
    workspace: { name: '1' },
    columns,
  })
  const { push, pull } = await serve({
    schema,
    tables: {
      links: source('links', ['id', 'list', 'label']),
      lists: source('lists', ['id', 'parent']),
    },
  })
  const revision = Object.fromEntries((await pull()).map((c) => [c.key, c.revision]))
  const answers = await push(
    ['links', 'new', { list: 'keep', label: 'y' }],
    ['links', 'moved', { list: 'child', label: 'x' }, revision.moved],
    ['links', 'replaced', null, revision.replaced],
    ['lists', 'child', { parent: 'root' }],
    ['lists', 'old', null, revision.old],
    ['lists', 'root', {}],
  )
  expect(answers.map((a) => a.refused)).toEqual(Array(6).fill(undefined))
  expect(await sql('SELECT * FROM app.links ORDER BY id')).toEqual([
    { id: 'moved', list: 'child', label: 'x' },
    { id: 'new', list: 'keep', label: 'y' },
  ])
  expect((await sql('SELECT id FROM app.lists ORDER BY id')).map((r) => r.id)).toEqual([
    'child',
    'keep',
    'root',
  ])
})

test('rows that moved away survive the deletion of their old parent, however many batches it takes', async () => {
  const { name, schema, sql } = await company()
  await pg.exec(`
    CREATE TABLE ${name}.folders(id text PRIMARY KEY);
    CREATE TABLE ${name}.moved(id text PRIMARY KEY, folder text NOT NULL REFERENCES ${name}.folders ON DELETE CASCADE);
    INSERT INTO ${name}.folders VALUES ('a'), ('b');
    INSERT INTO ${name}.moved SELECT i, 'a' FROM generate_series(100, 169) i`)
  const { device } = await serve({
    schema,
    tables: {
      // The parent comes first in the order of the keys.
      notes: { from: name + '.folders', workspace: { name: '1' }, columns: ['id'] },
      tasks: { from: name + '.moved', workspace: { name: '1' }, columns: ['id', 'folder'] },
    },
  })
  const { db, sync } = device()
  await sync.flush()
  const tasks = db.tasks as any
  for (const { id } of await tasks.toArray()) if (id < '165') await tasks.update(id, { folder: 'b' })
  await tasks.bulkDelete(['165', '166'])
  await db.notes.delete('a')
  await sync.flush()
  expect(await sync.conflicts()).toEqual([])
  expect(await sql('SELECT folder, count(*)::int AS n FROM app.moved GROUP BY folder')).toEqual([
    { folder: 'b', n: 65 },
  ])
  // The rest went with the folder.
  expect(await tasks.count()).toBe(65)
  expect(sync.getStatus()).toMatchObject({ state: 'ready', pending: 0 })
})

test('a few refused rows do not hold back a large batch', async () => {
  const { tables, schema, sql } = await company()
  const { push } = await serve({ schema, tables })
  const bad = new Set([0, 77, 78, 199])
  const answers = await push(
    ...Array.from({ length: 200 }, (_, i): [string, string, object] => [
      'tasks',
      't' + i,
      { title: bad.has(i) ? '' : 'T' + i },
    ]),
  )
  expect(answers.flatMap((a, i) => (a.refused ? [i] : []))).toEqual([...bad])
  expect(new Set(answers.filter((a) => !a.refused).map((a) => a.remote.revision)).size).toBe(196)
  expect(await sql('SELECT count(*)::int AS n FROM app.tasks')).toEqual([{ n: 196 }])
})

test('several statements of one transaction arrive as its result', async () => {
  const { name, schema, sql } = await company()
  await pg.exec(`CREATE TABLE ${name}.slots(id int PRIMARY KEY, team int, who text, n int DEFAULT 0);
    INSERT INTO ${name}.slots VALUES (3, 1, 'c'), (2, 1, 'b'), (1, 1, 'a'), (9, NULL, 'nobody')`)
  const { pull } = await serve({
    schema,
    tables: { slots: { from: name + '.slots', workspace: 'team', columns: ['id', 'who'] } },
  })
  const rows = async (space = '1') =>
    Object.fromEntries(
      (await pull(0, 'bia', space)).map((c) => [c.key, (c.value as { who: string } | null)?.who]),
    )
  expect(await rows()).toEqual({ 1: 'a', 2: 'b', 3: 'c' })
  const last = (await pull()).at(-1)!.revision
  // Each key goes to the row that had the one before.
  await sql('UPDATE app.slots SET id = id + 1 WHERE id < 9')
  expect(await rows()).toEqual({ 1: undefined, 2: 'a', 3: 'b', 4: 'c' })
  const changes = await pull(last)
  await pg.transaction(async (tx) => {
    await tx.exec(`
      UPDATE ${name}.slots SET who = 'x' WHERE id = 2; UPDATE ${name}.slots SET who = 'a' WHERE id = 2;
      INSERT INTO ${name}.slots VALUES (5, 1, 'short'), (6, 1, 'new'); DELETE FROM ${name}.slots WHERE id = 5;
      DELETE FROM ${name}.slots WHERE id = 3; INSERT INTO ${name}.slots VALUES (3, 1, 'again');
      UPDATE ${name}.slots SET team = 2 WHERE id = 4; UPDATE ${name}.slots SET team = 1 WHERE id = 9;
      INSERT INTO ${name}.slots VALUES (6, 1, 'merged'), (7, 1, 'seven')
        ON CONFLICT (id) DO UPDATE SET who = excluded.who`)
  })
  expect(await rows()).toEqual({
    1: undefined,
    2: 'a',
    3: 'again',
    4: undefined,
    5: undefined,
    6: 'merged',
    7: 'seven',
    9: 'nobody',
  })
  expect(await rows('2')).toEqual({ 4: 'c' })
  // The row that ended as it was did not get another revision.
  expect((await pull()).find((c) => c.key === 2)).toEqual(changes.find((c) => c.key === 2))
  await sql('UPDATE app.slots SET n = n + 1')
  await pg.transaction(async (tx) => {
    await tx.exec(`INSERT INTO ${name}.slots VALUES (8, 1, 'gone'); TRUNCATE ${name}.slots;
      INSERT INTO ${name}.slots VALUES (2, 1, 'only')`)
  })
  expect(Object.entries(await rows()).filter(([, who]) => who)).toEqual([['2', 'only']])
  // Nothing of an open transaction stays behind.
  expect(
    (await pg.query(`SELECT FROM ${schema}.dirty UNION ALL SELECT FROM ${schema}.open`)).rows,
  ).toEqual([])
})

test('a row that one statement changes more than once arrives as it is in the end', async () => {
  const { name, sql, schema } = await company()
  await sql(`CREATE TABLE app.people(id text PRIMARY KEY, team_id int)`)
  await sql(`CREATE TABLE app.cards(id text PRIMARY KEY, team_id int, title text, code text, version int NOT NULL DEFAULT 0,
    owner text REFERENCES app.people ON DELETE SET NULL ON UPDATE CASCADE,
    creator text REFERENCES app.people ON DELETE CASCADE ON UPDATE CASCADE,
    reviewer text REFERENCES app.people ON DELETE SET NULL ON UPDATE CASCADE)`)
  // It changes the row again before the statement that inserted it ends.
  await sql(`CREATE FUNCTION app.number() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    UPDATE app.cards SET code = 'C-' || NEW.title, version = version + 1 WHERE id = NEW.id; RETURN NULL; END $$`)
  await sql(`CREATE TRIGGER number AFTER INSERT OR UPDATE OF title ON app.cards
    FOR EACH ROW EXECUTE FUNCTION app.number()`)
  await sql(
    `INSERT INTO app.people SELECT p, 1 FROM unnest(ARRAY['ana', 'bia', 'caio', 'davi', 'eva']) p`,
  )
  const columns = ['id', 'title', 'code', 'version', 'owner', 'creator', 'reviewer']
  const from = (table: string) => ({ from: name + '.' + table, workspace: 'team_id' })
  const { pull, push, device } = await serve({
    schema,
    tables: { cards: { ...from('cards'), columns }, people: { ...from('people'), columns: ['id'] } },
  })
  const check = async (...expected: string[]) => {
    const rows = await sql(`SELECT ${columns} FROM app.cards ORDER BY id`)
    const changes = (await pull()).filter((c) => c.table === 'cards')
    expect(changes.flatMap((c) => c.value ?? []).sort((a, b) => (a.id < b.id ? -1 : 1))).toEqual(rows)
    expect(rows.map((r) => [r.id, r.code, r.owner, r.reviewer].join(' '))).toEqual(expected)
  }
  await sql(`INSERT INTO app.cards(id, team_id, title, owner, creator, reviewer) VALUES
    ('a', 1, 'A', 'ana', NULL, 'ana'), ('b', 1, 'B', 'bia', 'caio', 'eva'), ('c', 1, 'C', 'caio', NULL, 'davi')`)
  await check('a C-A ana ana', 'b C-B bia eva', 'c C-C caio davi')
  await sql(`UPDATE app.cards SET title = title || '2'`)
  await check('a C-A2 ana ana', 'b C-B2 bia eva', 'c C-C2 caio davi')
  await sql(`UPDATE app.people SET id = 'zoe' WHERE id = 'ana'`)
  await check('a C-A2 zoe zoe', 'b C-B2 bia eva', 'c C-C2 caio davi')
  // Each key of these cards has its own cascade, in an order that Postgres chooses.
  await sql(`DELETE FROM app.people WHERE id IN ('zoe', 'caio', 'davi')`)
  await check('a C-A2  ', 'c C-C2  ')
  // The same when a device deletes somebody.
  await sql(`UPDATE app.cards SET owner = 'eva', reviewer = 'eva' WHERE id = 'a'`)
  const { revision } = (await pull()).find((c) => c.key === 'eva')!
  expect(await push(['people', 'eva', null, revision])).toMatchObject([{ remote: { value: null } }])
  await check('a C-A2  ', 'c C-C2  ')
  // One statement that replaces a row, and one that moves a row out of the way of another.
  await sql(`WITH old AS (DELETE FROM app.cards WHERE id = 'a' RETURNING *)
    INSERT INTO app.cards(id, team_id, title) SELECT id, team_id, 'A3' FROM old`)
  await sql(`WITH old AS (UPDATE app.cards SET id = 'd' WHERE id = 'c' RETURNING *)
    INSERT INTO app.cards(id, team_id, title) SELECT 'c', team_id, 'C3' FROM old`)
  await check('a C-A3  ', 'c C-C3  ', 'd C-C2  ')
  await sql(`MERGE INTO app.cards t USING (VALUES ('A3', 'e'), ('new', 'f')) s(title, id) ON t.title = s.title
    WHEN MATCHED THEN UPDATE SET id = s.id WHEN NOT MATCHED THEN INSERT (id, team_id, title) VALUES (s.id, 1, s.title)`)
  await check('c C-C3  ', 'd C-C2  ', 'e C-A3  ', 'f C-new  ')
  // The answer to a device has what the trigger wrote.
  const { db, sync } = device('bia', { tables: ['tasks'] })
  expect(await push(['cards', 'g', { title: 'G' }])).toMatchObject([
    { remote: { value: { code: 'C-G', version: 1 } } },
  ])
  await sync.flush()
  expect(await db.tasks.toArray()).toEqual([])
})

test('a device also gets the rows that its own edit changed in the database', async () => {
  const { tables, sql, schema } = await company()
  const { device } = await serve({ schema, tables })
  const { db, sync } = device()
  await db.tasks.put({ id: 'a', title: 'A', project: 1 })
  await db.notes.bulkPut(['x', 'y'].map((id) => ({ id, task: 'a', text: id })))
  await sync.flush()
  await db.tasks.delete('a')
  await sync.flush()
  expect(await sql('SELECT * FROM app.notes')).toEqual([])
  expect(await db.notes.toArray()).toEqual([])
})

test('read rules follow the changes that other programs make', async () => {
  const { tables, sql, schema } = await company()
  await sql(
    `INSERT INTO app.tasks(id, team_id, title, project_id) VALUES ('a', 1, 'A', 1), ('b', 1, 'B', 2)`,
  )
  const { device, pull } = await serve({
    schema,
    tables: { ...tables, tasks: { ...tables.tasks, read: 'project' } },
  })
  const { db, sync } = device('ana')
  const titles = async () => {
    await sync.flush()
    return (await db.tasks.toArray()).map((t) => t.title)
  }
  expect(await titles()).toEqual(['A'])
  const last = (await pull()).at(-1)!.revision
  await sql(`UPDATE app.tasks SET project_id = 3 - project_id`)
  expect(await titles()).toEqual(['B'])
  await sql(`UPDATE app.tasks SET project_id = 5`)
  expect(await titles()).toEqual([])
  expect((await pull(last)).map((c) => [c.key, c.value])).toEqual([
    ['a', null],
    ['b', null],
  ])
  await sql(`TRUNCATE app.tasks CASCADE`)
  expect((await pull(last, 'eve')).length).toBe(2)
})

test('a table remembers the fields of every read rule that it had', async () => {
  const { tables, sql, schema } = await company()
  await sql(`INSERT INTO app.tasks(id, team_id, title, project_id) VALUES
    ('a', 1, 'A', 2), ('b', 1, 'B', 2), ('c', 1, 'C', 1)`)
  const own = (read?: string | string[]) => ({ schema, tables: { tasks: { ...tables.tasks, read } } })
  const strict = await serve(own(['project', 'title']))
  const { revision } = (await strict.pull()).at(-1)!
  const recorded = () => sql(`SELECT t, fields::text FROM ${schema}.rules`)
  expect(await recorded()).toEqual([{ t: 'tasks', fields: '{project,title}' }])
  const rows = `SELECT k, v::text, rev FROM ${schema}.docs ORDER BY k`
  const before = await sql(rows)
  // Another version of the server starts next to this one. It neither forgets a field nor copies the
  // rows again.
  await serve(own())
  await sql(`UPDATE app.tasks SET project_id = 3 WHERE id = 'a'`)
  await serve(own('labels'))
  await sql(`UPDATE app.tasks SET project_id = 3 WHERE id = 'b'`)
  expect((await recorded())[0].fields.slice(1, -1).split(',').sort()).toEqual([
    'labels',
    'project',
    'title',
  ])
  expect((await strict.pull(revision)).map((c) => [c.key, c.value])).toEqual([
    ['a', null],
    ['b', null],
  ])
  expect(await strict.pull(revision, 'ana')).toEqual([])
  expect((await sql(rows)).at(-1)).toEqual(before.at(-1))
})

test('starting again changes nothing, and a new list of columns updates the devices', async () => {
  const { tables, sql, schema } = await company()
  await sql(`INSERT INTO app.tasks(id, team_id, title) VALUES ('a', 1, 'A')`)
  const first = await serve({ schema, tables })
  const { db, sync } = first.device()
  await sync.flush()
  const before = await first.pull()
  const second = await serve({ schema, tables })
  expect(await second.pull()).toEqual(before)
  await first.close()
  await second.close()
  const third = await serve({
    schema,
    tables: { ...tables, tasks: { ...tables.tasks, columns: ['id', 'title', 'salary'] } },
  })
  expect((await third.pull()).map((c) => c.value)).toEqual([{ id: 'a', title: 'A', salary: 1000 }])
  expect(await db.tasks.get('a')).toHaveProperty('slug')
})

test('mistakes in the description of a table are found at the start', async () => {
  const { tables, name, schema } = await company()
  const attempt = (tasks: object) =>
    createSyncServer({
      pool: pg,
      schema,
      authorize: () => undefined,
      tables: { tasks: { ...tables.tasks, ...tasks } },
    }).then(
      () => 'no error',
      (e) => e.message,
    )
  expect(await attempt({ from: name + '.missing' })).toBe(
    `There is no table "${name}"."missing" for tasks`,
  )
  expect(await attempt({ columns: ['id', 'name'] })).toBe(
    `The table "${name}"."tasks" has no column name`,
  )
  expect(await attempt({ workspace: 'team' })).toBe(`The table "${name}"."tasks" has no column team`)
  expect(await attempt({ columns: ['title'] })).toBe('Add id to the columns of tasks')
  expect(await attempt({ key: 'position' })).toContain('needs a unique index')
  await pg.exec(`CREATE VIEW ${name}.view AS SELECT * FROM ${name}.tasks;
    CREATE TABLE ${name}.late(id text UNIQUE DEFERRABLE, team_id int)`)
  expect(await attempt({ from: name + '.view' })).toBe(`"${name}"."view" is not an ordinary table`)
  // A write to the whole table would skip the triggers of its partitions, and the other way round.
  await pg.exec(`CREATE TABLE ${name}.parts(id text PRIMARY KEY, team_id int) PARTITION BY LIST (id);
    CREATE TABLE ${name}.part PARTITION OF ${name}.parts DEFAULT;
    CREATE TABLE ${name}.parent(id text PRIMARY KEY, team_id int);
    CREATE TABLE ${name}.child(PRIMARY KEY (id)) INHERITS (${name}.parent)`)
  for (const from of ['parts', 'part', 'parent', 'child'])
    expect(await attempt({ from: name + '.' + from })).toContain('is not an ordinary table')
  expect(await attempt({ from: name + '.late', columns: ['id'] })).toContain('needs a unique index')
  // The key has to find one row of a workspace.
  await pg.exec(`CREATE TABLE ${name}.lines(id text, line int, team_id int, PRIMARY KEY (id, line));
    CREATE TABLE ${name}.extra(id text, line int UNIQUE, team_id int);
    CREATE UNIQUE INDEX ON ${name}.extra(line) INCLUDE (id);
    CREATE UNIQUE INDEX ON ${name}.extra(lower(id));
    CREATE UNIQUE INDEX ON ${name}.extra(team_id, lower(id));
    CREATE UNIQUE INDEX ON ${name}.extra(id) WHERE line > 0;
    CREATE TABLE ${name}.pairs(id text, team_id int, PRIMARY KEY (team_id, id))`)
  for (const [table, workspace] of [
    ['lines', 'team_id'],
    ['extra', 'team_id'],
    ['pairs', { name: '1' }],
  ] as const)
    expect(await attempt({ from: name + '.' + table, columns: ['id'], workspace })).toContain(
      'needs a unique index',
    )
  expect(await attempt({ columns: { id: 'id', a: 'title', b: 'title' } })).toContain('same column')
  await expect(serve({ schema: 'No Spaces' })).rejects.toThrow('short lowercase name')
  for (const long of ['a b', 'a'.repeat(33)])
    await expect(serve({ schema, tables: { [long]: tables.tasks } })).rejects.toThrow('short name')
  // Nothing was installed by any of them.
  expect((await pg.query(`SELECT to_regnamespace($1) AS found`, [schema])).rows).toEqual([
    { found: null },
  ])
  // Two workspaces can have the same key.
  await pg.exec(`INSERT INTO ${name}.pairs VALUES ('a', 1), ('a', 2)`)
  const pairs = { from: name + '.pairs', workspace: 'team_id', columns: ['id'] }
  const { pull, push } = await serve({ schema, tables: { pairs } })
  await push(['pairs', 'a', null, (await pull())[0].revision])
  expect((await pull()).map((c) => c.value)).toEqual([null])
  expect((await pull(0, 'bia', '2')).map((c) => c.value)).toEqual([{ id: 'a' }])
})

test('documents are never replaced by an empty table, and a table is disconnected on purpose', async () => {
  const { tables, sql, schema, name } = await company()
  const loose = await serve({ schema, tables: { tasks: {} } })
  await loose.push(['tasks', 'a', { title: 'Document' }])
  await expect(serve({ schema, tables: { tasks: tables.tasks } })).rejects.toThrow(
    'tasks already has documents',
  )
  await loose.push(['tasks', 'a', null, 1])
  const { push } = await serve({ schema, tables: { tasks: tables.tasks } })
  await push(['tasks', 'b', { title: 'Row' }])
  await expect(serve({ schema, tables: {} })).rejects.toThrow('tasks is still connected')
  await pg.exec(`CREATE TABLE ${name}.other(LIKE ${name}.tasks INCLUDING ALL)`)
  await expect(
    serve({ schema, tables: { tasks: { ...tables.tasks, from: name + '.other' } } }),
  ).rejects.toThrow(`The table tasks is still connected to ${name}.tasks`)
  await pg.exec(disconnect('tasks', name + '.tasks', { schema }))
  await sql(`UPDATE app.tasks SET title = 'Later'`)
  // What devices write now would disappear when the table is connected again.
  for (const documents of [{ tasks: {} }, undefined])
    await expect(serve({ schema, tables: documents })).rejects.toThrow(
      'The table tasks was disconnected. Connect it again',
    )
  // Connecting again compares every row.
  const again = await serve({ schema, tables: { tasks: tables.tasks } })
  expect((await again.pull()).at(-1)!.value).toMatchObject({ title: 'Later' })
  // The rows can also become documents for good.
  await pg.exec(disconnect('tasks', name + '.tasks', { schema }))
  const without = await serve({ schema, tables: { notes: {} } })
  expect(await without.pull()).toEqual([])
  await pg.exec(`DELETE FROM ${schema}.sources WHERE t = 'tasks'`)
  const after = await serve({ schema, tables: { tasks: {} } })
  await after.push(['tasks', 'c', { title: 'Document' }])
  expect((await after.pull()).map((c) => c.value?.title)).toEqual([undefined, 'Later', 'Document'])
})

test('changes that no trigger saw are found on request and after a table is created again', async () => {
  const { tables, sql, schema, name } = await company()
  await sql(`INSERT INTO app.notes(id, team_id, task_id, body) SELECT 'n', 1, id, 'x' FROM app.tasks`)
  await sql(`INSERT INTO app.tasks(id, team_id, title) VALUES ('a', 1, 'A'), ('b', 1, 'B')`)
  const { pull, refresh } = await serve({ schema, tables })
  const silent = async (text: string) => {
    await pg.exec(`SET session_replication_role = replica`)
    await sql(text)
    await pg.exec(`SET session_replication_role = DEFAULT`)
  }
  const last = (await pull()).at(-1)!.revision
  await silent(`UPDATE app.tasks SET title = 'Hidden' WHERE id = 'a'`)
  await silent(`DELETE FROM app.tasks WHERE id = 'b'`)
  expect(await pull(last)).toEqual([])
  await refresh('tasks')
  expect((await pull(last)).map((c) => [c.key, c.value?.title])).toEqual([
    ['a', 'Hidden'],
    ['b', undefined],
  ])
  await pg.exec(
    `ALTER TABLE ${name}.tasks DISABLE TRIGGER USER; UPDATE ${name}.tasks SET title = 'Off'`,
  )
  const { pull: after } = await serve({ schema, tables })
  expect((await after()).find((c) => c.key === 'a')!.value).toMatchObject({ title: 'Off' })
  await sql(`UPDATE app.tasks SET title = 'On'`)
  expect((await after()).find((c) => c.key === 'a')!.value).toMatchObject({ title: 'On' })
  // Postgres follows a new name and refuses to drop a column that devices get.
  await pg.exec(`ALTER TABLE ${name}.tasks RENAME COLUMN project_id TO area_id`)
  await sql(`UPDATE app.tasks SET area_id = 4`)
  expect((await after()).find((c) => c.key === 'a')!.value).toMatchObject({ project: 4 })
  await expect(pg.exec(`ALTER TABLE ${name}.tasks DROP COLUMN area_id`)).rejects.toThrow('depend')
})

test('a migration can change every column that devices do not get', async () => {
  const { tables, sql, schema, name } = await company()
  await sql(`INSERT INTO app.tasks(id, team_id, title) VALUES ('a', 1, 'A'), ('x', 2, 'X')`)
  const start = () => serve({ schema, tables: { tasks: tables.tasks } })
  const { pull } = await start()
  const alter = (change: string) => pg.exec(`ALTER TABLE ${name}.tasks ${change}`)
  const last = async (key = 'a') => (await pull()).find((c) => c.key === key)?.value
  let position = 10
  const works = async () => {
    await sql(`UPDATE app.tasks SET position = ${++position}`)
    expect(await last()).toMatchObject({ title: 'A', position })
  }
  for (const change of [
    'ADD COLUMN extra int DEFAULT 5',
    `ADD COLUMN note text NOT NULL DEFAULT ''`,
    'ADD COLUMN made timestamptz DEFAULT now()',
    'ADD COLUMN ref uuid DEFAULT gen_random_uuid()',
    'ADD COLUMN twice int GENERATED ALWAYS AS (extra * 2) STORED',
    'ADD COLUMN number bigserial',
    'ALTER COLUMN salary TYPE bigint',
    'ALTER COLUMN note TYPE varchar(500)',
    "ALTER COLUMN title SET DEFAULT '?'",
    'DROP COLUMN salary',
    'RENAME COLUMN extra TO other',
  ]) {
    await alter(change)
    await works()
  }
  // A column that devices get can have another name. Postgres refuses the rest.
  await alter('RENAME COLUMN id TO uid')
  await alter('RENAME COLUMN team_id TO team')
  await alter('RENAME COLUMN project_id TO area')
  await sql(`INSERT INTO app.tasks(uid, team, title, area) VALUES ('b', 1, 'B', 3), ('y', 2, 'Y', 3)`)
  expect(await last('b')).toMatchObject({ id: 'b', title: 'B', project: 3 })
  await sql(`UPDATE app.tasks SET area = 4 WHERE uid = 'b'`)
  expect(await last('b')).toMatchObject({ project: 4 })
  await sql(`UPDATE app.tasks SET uid = 'c' WHERE uid = 'b'`)
  await sql(`UPDATE app.tasks SET team = 1 WHERE uid = 'y'`)
  expect([await last('b'), await last('c'), await last('y')]).toMatchObject([
    null,
    { id: 'c' },
    { id: 'y' },
  ])
  await expect(alter('DROP COLUMN area')).rejects.toThrow('depend')
  await expect(alter('ALTER COLUMN due TYPE date')).rejects.toThrow('view')
  // The writes of other programs work even after someone insists.
  await alter('DROP COLUMN area CASCADE')
  await works()
  await sql(`DELETE FROM app.tasks WHERE uid = 'c'`)
  expect(await last('c')).toBe(null)
  expect(await last('y')).toMatchObject({ title: 'Y' })
  await expect(start()).rejects.toThrow('has no column id')
  // A new column with the name that another one had is another column.
  await alter('RENAME COLUMN uid TO id')
  await alter('RENAME COLUMN team TO team_id')
  await alter('ADD COLUMN project_id int DEFAULT 8')
  await start()
  await works()
  expect(await last()).toMatchObject({ project: 8 })
  await alter('RENAME COLUMN project_id TO old')
  await alter('ADD COLUMN project_id int DEFAULT 9')
  await sql(`UPDATE app.tasks SET old = 7 WHERE id = 'a'`)
  expect(await last()).toMatchObject({ project: 7 })
  await start()
  expect([await last(), await last('y')]).toMatchObject([{ project: 9 }, { project: 9 }])
})

test('a table that is created again copies its rows, also when a migration tool runs the SQL', async () => {
  const { sql, schema: own, name } = await company()
  const create = `CREATE TABLE ${name}.items(gone int, id text PRIMARY KEY, team int, title text);
    ALTER TABLE ${name}.items DROP COLUMN gone`
  await pg.exec(`${create}; INSERT INTO ${name}.items VALUES ('a', 1, 'A'), ('b', 1, 'B')`)
  const options = {
    schema: own,
    tables: { items: { from: name + '.items', workspace: 'team', columns: ['id', 'title'] } },
  }
  const titles = async () => {
    const { pull, close } = await serve({ ...options, setup: false })
    const changes = await pull()
    await close()
    return Object.fromEntries(changes.map((c) => [c.key, c.value?.title]))
  }
  await pg.exec(schema(options))
  expect(await titles()).toEqual({ a: 'A', b: 'B' })
  // The columns of the new table have other numbers.
  await pg.exec(`DROP TABLE ${name}.items CASCADE; CREATE TABLE ${name}.items(title text, team int, id text PRIMARY KEY);
    INSERT INTO ${name}.items VALUES ('A again', 1, 'a'), ('C', 1, 'c')`)
  await expect(titles()).rejects.toThrow('Run the SQL of schema()')
  await pg.exec(schema(options))
  expect(await titles()).toEqual({ a: 'A again', b: undefined, c: 'C' })
  await pg.exec(
    `ALTER TABLE ${name}.items DISABLE TRIGGER USER; UPDATE ${name}.items SET title = 'silent';`,
  )
  await pg.exec(schema(options))
  expect(await titles()).toEqual({ a: 'silent', b: undefined, c: 'silent' })
  await sql(`UPDATE app.items SET title = 'loud'`)
  expect(await titles()).toEqual({ a: 'loud', b: undefined, c: 'loud' })
})

test('one workspace for every row can become a column with the workspace of each', async () => {
  const { tables, sql, schema } = await company()
  await sql(`INSERT INTO app.tasks(id, team_id, title) VALUES ('a', 1, 'A'), ('b', 2, 'B')`)
  // Its name is not a value that the column can have.
  const everything = { ...tables.tasks, workspace: { name: 'acme' } }
  const one = await serve({ schema, tables: { tasks: everything } })
  const keys = async (server: typeof one, workspace: string) =>
    (await server.pull(0, 'bia', workspace)).map((c) => c.key + (c.value ? '' : ' left'))
  expect(await keys(one, 'acme')).toEqual(['a', 'b'])
  const each = await serve({ schema, tables: { tasks: tables.tasks } })
  expect(await keys(each, 'acme')).toEqual(['a left', 'b left'])
  expect([await keys(each, '1'), await keys(each, '2')]).toEqual([['a'], ['b']])
  const back = await serve({ schema, tables: { tasks: everything } })
  expect(await keys(back, 'acme')).toEqual(['a', 'b'])
  expect(await keys(back, '1')).toEqual(['a left'])
})

test('a role with few privileges is enough, and rows that a policy hides never look deleted', async () => {
  const { tables, sql, schema, name } = await company()
  const role = name + '_role'
  await sql(`INSERT INTO app.tasks(id, team_id, title) VALUES ('a', 1, 'A')`)
  await pg.exec(`CREATE ROLE ${role}; GRANT CREATE ON DATABASE ${await databaseName()} TO ${role};
    GRANT USAGE ON SCHEMA ${name} TO ${role};
    GRANT SELECT, INSERT, UPDATE, DELETE, TRIGGER ON ${name}.tasks TO ${role}`)
  const pool: Driver = {
    query: (text, values) => pool.transaction((tx) => tx.query(text, values)),
    transaction: (work) =>
      pg.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE ' + role)
        return work(tx)
      }),
  }
  const own = { tasks: tables.tasks }
  const { pull, push, refresh, close } = await serve({ schema, tables: own, pool })
  await push(['tasks', 'b', { title: 'B' }])
  await sql(`UPDATE app.tasks SET position = 8 WHERE id = 'a'`)
  expect((await pull()).map((c) => [c.key, c.value?.position])).toEqual([
    ['b', 7],
    ['a', 8],
  ])
  await pg.exec(`ALTER TABLE ${name}.tasks ENABLE ROW LEVEL SECURITY`)
  await expect(refresh('tasks')).rejects.toThrow('row-level security policy')
  // The changes of other programs still arrive, whatever the role of Sync can read.
  const { revision } = (await pull()).at(-1)!
  await sql(`UPDATE app.tasks SET position = 9`)
  await sql(`REVOKE SELECT ON app.tasks FROM ${role}`)
  await sql(`UPDATE app.tasks SET id = 'c' WHERE id = 'b'`)
  expect((await pull(revision)).map((c) => [c.key, c.value?.position]).sort()).toEqual([
    ['a', 9],
    ['b', undefined],
    ['c', 9],
  ])
  await sql(`GRANT SELECT ON app.tasks TO ${role}`)
  await expect(serve({ schema, tables: own, pool })).rejects.toThrow('row-level security policy')
  await close()
  // A first copy without those rows would look complete.
  await pg.exec(disconnect('tasks', name + '.tasks', { schema }))
  await expect(serve({ schema, tables: own, pool })).rejects.toThrow('row-level security policy')
})

test('the statements can run in a migration instead', async () => {
  const { tables, sql, schema: name } = await company()
  const options = { schema: name, tables }
  await expect(serve({ ...options, setup: false })).rejects.toThrow('Run the SQL of schema()')
  await pg.exec(schema(options))
  await pg.exec(schema(options))
  await sql(`INSERT INTO app.tasks(id, team_id, title) VALUES ('a', 1, 'A')`)
  const { pull } = await serve({ ...options, setup: false })
  expect((await pull()).map((c) => c.key)).toEqual(['a'])
  expect(schema()).toContain('CREATE SCHEMA IF NOT EXISTS "quarkstore"')
})

test('a server does not have to own what a migration created', async () => {
  const { tables, sql, schema: name, name: app } = await company()
  const own = { tasks: { ...tables.tasks, read: 'project' } }
  await sql(`INSERT INTO app.tasks(id, team_id, title, project_id) VALUES ('a', 1, 'A', 1)`)
  await pg.exec(schema({ schema: name, tables: own }))
  const role = app + '_server',
    other = app + '_other'
  await pg.exec(`CREATE ROLE ${role}; GRANT USAGE ON SCHEMA ${app}, ${name} TO ${role};
    CREATE ROLE ${other}; GRANT USAGE ON SCHEMA ${app} TO ${other};
    GRANT SELECT, UPDATE ON ${app}.tasks TO ${other};
    GRANT SELECT, INSERT, UPDATE, DELETE ON ${app}.tasks TO ${role};
    GRANT ALL ON ALL TABLES IN SCHEMA ${name} TO ${role};
    GRANT ALL ON ALL SEQUENCES IN SCHEMA ${name} TO ${role}`)
  const pool: Driver = {
    query: (text, values) => pool.transaction((tx) => tx.query(text, values)),
    transaction: (work) =>
      pg.transaction(async (tx) => {
        await tx.query('SET LOCAL ROLE ' + role)
        return work(tx)
      }),
  }
  const { pull, push, refresh } = await serve({ schema: name, tables: own, pool, setup: false })
  await push(['tasks', 'b', { title: 'B', project: 2 }])
  // Another program knows nothing of Sync and has no privileges on its schema.
  await pg.transaction(async (tx) => {
    await tx.query('SET LOCAL ROLE ' + other)
    await tx.query(`UPDATE ${app}.tasks SET project_id = 3 WHERE id = 'a'`)
  })
  await refresh('tasks')
  expect((await pull()).map((c) => [c.key, c.value])).toMatchObject([
    ['b', { title: 'B' }],
    ['a', null],
  ])
  // The triggers run as their owner, and their arguments are SQL.
  const attach = pool.transaction(async (tx) => {
    await tx.query('CREATE TEMP TABLE mine(id text)')
    await tx.query(`CREATE TRIGGER mine AFTER INSERT ON mine REFERENCING NEW TABLE AS new_rows
      FOR EACH STATEMENT EXECUTE FUNCTION ${name}.changed('tasks')`)
  })
  await expect(attach).rejects.toThrow('permission denied for function')
})

test('other programs can change a table in public whatever their search path is', async () => {
  const { schema } = await company()
  const from = 'plain_' + schema
  await pg.exec(`CREATE TABLE public.${from}(id int PRIMARY KEY, title text)`)
  const { pull } = await serve({
    schema,
    tables: { tasks: { from, workspace: { name: '1' }, columns: ['id', 'title'] } },
  })
  await pg.exec(`SET search_path = pg_catalog; INSERT INTO public.${from} VALUES (1, 'a'), (2, 'b');
    UPDATE public.${from} SET id = 3 WHERE id = 2; DELETE FROM public.${from} WHERE id = 1; RESET search_path`)
  expect(Object.fromEntries((await pull()).map((c) => [c.key, c.value]))).toEqual({
    1: null,
    2: null,
    3: { id: 3, title: 'b' },
  })
  await pg.exec(disconnect('tasks', from, { schema }))
  await pg.exec(`DROP TABLE public.${from}`)
})

test('columns can have any name', async () => {
  const { name, schema } = await company()
  const columns = [
    'id',
    'space',
    's',
    'r',
    'n',
    'o',
    'c',
    'e',
    'f',
    'i',
    't',
    'u',
    'w',
    'k',
    'v',
    'x',
    'a',
  ]
  columns.push('key', 'version', 'live', 'keys', 'user', 'ti tle', 'we"ird', '$1', '%s', "quo'te")
  columns.push('quark_table', 'quark_key', 'quark_fields', 'before', 'after', 'Id')
  const quoted = columns.map((c) => '"' + c.replaceAll('"', '""') + '"')
  const list = quoted.slice(1).map((c) => c + ' text')
  for (const [i, workspace] of (['space', { name: '1' }] as const).entries()) {
    const table = `${name}."odd ""${i}"`
    await pg.exec(`CREATE TABLE ${table}(id text PRIMARY KEY, ${list})`)
    const { pull, push } = await serve({
      schema: schema + i,
      tables: { odd: { from: `${name}.odd "${i}`, workspace, columns } },
    })
    const row = (id: string) => Object.fromEntries(columns.map((c) => [c, c === 'id' ? id : '1']))
    await pg.exec(`INSERT INTO ${table} VALUES ('a', ${quoted.slice(1).map(() => "'1'")})`)
    expect((await pull()).at(-1)!.value).toEqual(row('a'))
    for (const c of quoted.slice(2)) await pg.exec(`UPDATE ${table} SET ${c} = '2'`)
    expect((await pull()).at(-1)!.value).toEqual({
      ...Object.fromEntries(columns.map((c) => [c, '2'])),
      id: 'a',
      space: '1',
    })
    const [{ remote }] = await push(['odd', 'b', row('b')])
    expect(remote.value).toEqual(row('b'))
    expect(await push(['odd', 'b', { ...row('b'), v: 'edited' }, remote.revision])).toMatchObject([
      { remote: { value: { v: 'edited' } } },
    ])
    await pg.exec(`DELETE FROM ${table}`)
    expect((await pull()).map((c) => [c.key, c.value])).toEqual([
      ['a', null],
      ['b', null],
    ])
  }
})

test('a small write never reads the whole table', async () => {
  const { name, schema } = await company()
  await pg.exec(`CREATE EXTENSION citext;
    CREATE TABLE ${name}.large(id int PRIMARY KEY, team int, title text);
    CREATE TABLE ${name}.words(id citext PRIMARY KEY, team int, title text);
    INSERT INTO ${name}.large SELECT i, i % 50, 'x' FROM generate_series(1, 5000) i;
    INSERT INTO ${name}.words SELECT 'W' || i, i % 50, 'x' FROM generate_series(1, 5000) i;
    ANALYZE ${name}.large; ANALYZE ${name}.words`)
  const source = (from: string) => ({ from: name + from, workspace: 'team', columns: ['id', 'title'] })
  const { pull } = await serve({ schema, tables: { large: source('.large'), words: source('.words') } })
  // Rows that scans of the whole table have read.
  const read = async (table: string) => {
    await pg.query('SELECT pg_stat_force_next_flush()')
    const { rows } = await pg.query<{ n: number }>(
      'SELECT seq_tup_read::int AS n FROM pg_stat_user_tables WHERE relid = $1::text::regclass',
      [name + '.' + table],
    )
    return rows[0].n
  }
  const scanned = async (table: string, write: string) => {
    const before = await read(table)
    await pg.exec(write)
    return (await read(table)) - before
  }
  // Two for each workspace, because nothing indexes the team here, and one to find all of those.
  for (const table of ['large', 'words']) expect(await read(table)).toBeLessThan(105 * 5000)
  const small = async (table: string, id: string) => {
    const where = `WHERE id = '${id}'`
    for (const write of [
      `UPDATE ${name}.${table} SET title = title || '!' ${where}`,
      `DELETE FROM ${name}.${table} ${where}`,
      `INSERT INTO ${name}.${table} VALUES ('${id}', 1, 'new')`,
    ])
      expect(await scanned(table, write), write).toBe(0)
  }
  await small('large', '51')
  await small('words', 'W51')
  // A connection must not keep what suits a write to every row.
  await pg.exec(`UPDATE ${name}.large SET title = 'all'`)
  await small('large', '101')
  // The column finds both of these. Devices tell them apart.
  await pg.exec(`UPDATE ${name}.words SET id = 'w51' WHERE id = 'W51'`)
  const words = (await pull()).filter((c) => String(c.key).toLowerCase() === 'w51')
  expect(words.map((c) => [c.key, c.value?.title])).toEqual([
    ['W51', undefined],
    ['w51', 'new'],
  ])
})

test('Sync never makes the writes of another program fail', async () => {
  const { name } = await company()
  const schema = 'the_longest_name_here'
  const table = 'a_table_with_a_long_name_as_well'
  await pg.exec(`CREATE TABLE ${name}.long(id text PRIMARY KEY, team text, title text)`)
  const { pull, call } = await serve({
    schema,
    tables: { [table]: { from: name + '.long', workspace: 'team', columns: ['id', 'title'] } },
  })
  // These do not compress, and an index has no space for them next to the other columns.
  const noise = (length: number) => Array.from({ length }, () => Math.random().toString(36)[2]).join('')
  const insert = `INSERT INTO ${name}.long VALUES ($1, $2, 'x')`
  await pg.query(insert, ['short', '1'])
  await pg.query(insert, [noise(2600), '1'])
  await pg.query(insert, ['other', noise(9000)])
  await pg.query(insert, ['none', null])
  expect((await pull()).map((c) => c.key)).toEqual(['short'])
  await pg.exec(`UPDATE ${name}.long SET title = 'y'; DELETE FROM ${name}.long WHERE id <> 'short'`)
  expect((await pull()).map((c) => [c.key, c.value!.title])).toEqual([['short', 'y']])
  // The same limit for a device, which gets an answer instead of an error of the index.
  const operations = [{ id: 'long', table, key: 'é'.repeat(1010), value: null, revision: 0 }]
  expect(await call('push', { operations })).toMatchObject({
    status: 413,
    message: 'The key of a row is too long',
  })

  // One transaction can change more workspaces than Postgres has space for locks.
  await pg.exec(
    `INSERT INTO ${name}.long SELECT 'k' || i, 'team ' || i, 'x' FROM generate_series(1, 5000) i`,
  )
  const results =
    await pg.exec(`BEGIN; UPDATE ${name}.long SET title = 'z'; SET CONSTRAINTS ALL IMMEDIATE;
    SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid(); COMMIT`)
  const [{ n }] = results.find((r) => r.rows.length)!.rows as { n: number }[]
  expect(n).toBeGreaterThan(900)
  expect(n).toBeLessThanOrEqual(1024)
  expect((await pull(0, 'bia', 'team 4999')).map((c) => c.value!.title)).toEqual(['z'])
})

test('a value has the same text whatever the settings of another program are', async () => {
  const { name, schema } = await company()
  await pg.exec(`CREATE TABLE ${name}.formats(id int PRIMARY KEY, title text, at timestamptz, day daterange,
    span interval, n float8, bytes bytea);
    INSERT INTO ${name}.formats VALUES (1, 'a', '2026-12-22 10:00-03', '[2026-02-01,2026-03-04)',
      '-1 day 02:03', 0.1 + 0.2::float8, '\\x00ff')`)
  const columns = ['id', 'title', 'at', 'day', 'span', 'n', 'bytes']
  const { pull } = await serve({
    schema,
    tables: { formats: { from: name + '.formats', workspace: { name: '1' }, columns } },
  })
  const [first] = await pull()
  expect(first.value).toEqual({
    id: 1,
    title: 'a',
    at: '2026-12-22T13:00:00+00:00',
    day: '[2026-02-01,2026-03-04)',
    span: '-1 days +02:03:00',
    n: 0.1 + 0.2,
    bytes: '\\x00ff',
  })
  await pg.exec(`BEGIN; SET LOCAL timezone = 'Asia/Tokyo'; SET LOCAL datestyle = 'German';
    SET LOCAL intervalstyle = 'sql_standard'; SET LOCAL extra_float_digits = -5; SET LOCAL bytea_output = 'escape';
    UPDATE ${name}.formats SET title = 'b'; COMMIT`)
  expect((await pull(first.revision)).map((c) => c.value)).toEqual([{ ...first.value, title: 'b' }])
})

test('a push that is repeated after a lost reply gets the same answer', async () => {
  const { tables, sql, schema } = await company()
  const { call, http } = await serve({ schema, tables })
  const op = { id: 'once', table: 'tasks', key: 'a', value: { id: 'a', title: 'A' }, revision: 0 }
  const first = await call('push', { operations: [op] })
  const second = await call('push', { operations: [op] })
  expect(second).toEqual({ ...first, previous: first.results[0].remote.revision })
  expect(first.results[0].remote.value).toMatchObject({ position: 7 })
  // Later changes do not turn the old answer into another one.
  await sql(`UPDATE app.tasks SET title = 'Later'`)
  const third = await call('push', { operations: [op] })
  expect(third.results).toEqual([
    { id: 'once', remote: { ...op, id: undefined, revision: first.results[0].remote.revision } },
  ])
  expect(await call('push', { operations: [{ ...op, value: { id: 'a', title: 'B' } }] })).toMatchObject(
    {
      status: 409,
      message: 'The operation once was another change before',
    },
  )
  const health = await http('http://local/health')
  expect(await health.json()).toEqual({ ok: true })
})

test('a key that the column cannot hold is refused alone', async () => {
  const { name, schema } = await company()
  await pg.exec(`CREATE TABLE ${name}.numbers(id int PRIMARY KEY, title text)`)
  const { call } = await serve({
    schema,
    tables: {
      numbers: { from: name + '.numbers', workspace: { name: '1' }, columns: ['id', 'title'] },
    },
  })
  const operations = [1, 'one', 2.5, 3].map((key, i) => ({
    id: 'k' + i,
    table: 'numbers',
    key,
    value: { id: key, title: 'x' },
    revision: 0,
  }))
  const { results } = await call('push', { operations })
  expect(results.map((r: { refused?: string }) => r.refused)).toEqual([
    undefined,
    '22P02',
    '22P02',
    undefined,
  ])
  // The number is stored as another key than the device has.
  const rounded = { ...operations[0], id: 'k4', key: '4', value: { id: '4', title: 'x' } }
  expect((await call('push', { operations: [rounded] })).results[0].refused).toBe('ignored')
  expect((await call('pull')).changes.map((c: Remote) => c.key)).toEqual([1, 3])
})

test('a repeated push does not show what the first answer hid', async () => {
  const { tables, sql, schema } = await company()
  await sql(`CREATE FUNCTION app.route() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF NEW.title = 'Escalate' THEN NEW.project_id = 9; NEW.labels = '{secret}'; END IF; RETURN NEW; END $$`)
  await sql(`CREATE TRIGGER route BEFORE INSERT ON app.tasks FOR EACH ROW EXECUTE FUNCTION app.route()`)
  const { call } = await serve({ schema, tables: { tasks: { ...tables.tasks, read: 'project' } } })
  const value = { id: 'a', title: 'Escalate', project: 1 }
  const operations = [{ id: 'one', table: 'tasks', key: 'a', value, revision: 0 }]
  const first = await call('push', { operations }, 'ana')
  expect(first.results).toMatchObject([{ remote: { key: 'a', value: null } }])
  expect((await call('push', { operations }, 'ana')).results).toEqual(first.results)
})

test('a row that the database moves out of reach leaves the device that wrote it', async () => {
  const { name, tables, schema } = await company()
  await pg.exec(`
    CREATE FUNCTION ${name}.archive() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.title = 'Done' THEN NEW.project_id = 2; END IF; RETURN NEW; END $$;
    CREATE TRIGGER archive BEFORE UPDATE ON ${name}.tasks FOR EACH ROW EXECUTE FUNCTION ${name}.archive()`)
  const { device } = await serve({
    schema,
    tables: { ...tables, tasks: { ...tables.tasks, read: 'project' } },
  })
  const ana = device('ana'),
    bia = device('bia')
  await ana.db.tasks.bulkPut([1, 2].map((i) => ({ id: 't' + i, title: 'T' + i, project: 1 })))
  await ana.sync.flush()
  await ana.db.tasks.update('t1', { title: 'Done' })
  await ana.sync.flush()
  expect((await ana.db.tasks.toArray()).map((t) => t.id)).toEqual(['t2'])
  expect(ana.sync.getStatus()).toMatchObject({ pending: 0, conflicts: 0 })
  await bia.sync.flush()
  expect((await bia.db.tasks.toArray()).map((t) => t.title)).toEqual(['Done', 'T2'])
})

test('one workspace can have every row of a table', async () => {
  const { tables, sql, schema } = await company()
  await sql(`INSERT INTO app.tasks(id, team_id, title) VALUES ('a', 1, 'A'), ('b', 2, 'B')`)
  const { pull, push } = await serve({
    schema,
    tables: {
      tasks: { ...tables.tasks, workspace: { name: '1' }, columns: ['id', 'title', 'team_id'] },
    },
  })
  expect((await pull()).map((c) => c.key).sort()).toEqual(['a', 'b'])
  expect(await push(['tasks', 'c', { title: 'C', team_id: 3 }])).toMatchObject([
    { remote: { value: { id: 'c', title: 'C', team_id: 3 } } },
  ])
})

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
test('files are stored in parts, checked, counted and cleaned up', async () => {
  const name = 'files' + count++
  const { device, call, cleanup, compact, push } = await serve({
    schema: name,
    maxStorage: 200000,
    maxAttachment: 180000,
  })
  const { sync } = device()
  const bytes = new Uint8Array(150000).map((_, i) => i)
  const attachment = await sync.upload(bytes)
  expect(await sync.download(attachment)).toEqual(bytes)
  const part = await call('download', { hash: attachment.$attachment, offset: 70000 })
  expect(Buffer.from(part.data, 'base64')).toEqual(Buffer.from(bytes.subarray(70000, 70000 + 65536)))
  expect((await call('metrics')).bytes).toBe(150000)
  // A digest that does not match discards the upload.
  const data = Buffer.from('abc').toString('base64')
  const wrong = hash(Buffer.from('x'))
  expect((await call('upload', { hash: wrong, offset: 0, data, end: false })).offset).toBe(3)
  expect((await call('upload', { hash: wrong, offset: 3, data, end: true })).status).toBe(422)
  expect(await call('stat', { hash: wrong })).toMatchObject({ offset: 0, complete: false })
  expect((await call('metrics')).bytes).toBe(150000)
  expect(
    (await call('upload', { hash: wrong, offset: 0, data: Buffer.alloc(60000).toString('base64') }))
      .status,
  ).toBe(507)
  expect((await call('download', { hash: wrong, offset: 0 })).status).toBe(404)
  // A part that arrives twice, and a file without contents.
  expect(
    await call('upload', { hash: attachment.$attachment, offset: 0, data, end: true }),
  ).toMatchObject({
    offset: 150000,
    complete: true,
  })
  const empty = hash(Buffer.alloc(0))
  expect((await call('upload', { hash: empty, offset: 0, data: '' })).status).toBe(400)
  expect(await call('upload', { hash: empty, offset: 0, data: '', end: true })).toMatchObject({
    offset: 0,
    complete: true,
  })
  expect(await call('download', { hash: empty, offset: 0 })).toMatchObject({ data: '', size: 0 })
  const op = (id: string, value: object | null, revision = 0) => ({
    id,
    table: 'docs',
    key: 1,
    value,
    revision,
  })
  expect((await call('push', { operations: [op('1', { file: { $attachment: wrong } })] })).status).toBe(
    409,
  )
  const saved = await call('push', { operations: [op('1', { file: attachment })] })
  const { revision } = saved.results[0].remote
  // Files in use and recent files stay.
  const old = `UPDATE ${name}.files SET modified = now() - interval '2 days'`
  await pg.exec(old)
  expect(await cleanup('1')).toBe(1)
  expect(await call('stat', { hash: empty })).toMatchObject({ complete: false })
  await call('push', { operations: [op('2', { file: null }, revision)] })
  expect(await cleanup('1')).toBe(1)
  expect((await call('metrics')).bytes).toBeLessThan(400)
  expect(await call('cleanup')).toEqual({ status: 200, removed: 0 })
  expect((await call('nothing')).status).toBe(404)
  await pg.exec(`UPDATE ${name}.receipts SET created = now() - interval '50 days'`)
  expect(await compact('1')).toBe(revision + 1)
  // Its receipt is gone, so the first operation is compared with the row again.
  expect(await call('push', { operations: [op('1', { file: attachment })] })).toMatchObject({
    results: [{ conflict: true, discardedThrough: revision + 1 }],
  })
  expect((await push(['docs', 'z', { n: 1 }, 5]))[0]).toMatchObject({
    conflict: true,
    discardedThrough: revision + 1,
  })
})

test('storage limits drop the oldest receipts first and refuse what does not fit', async () => {
  const { push, call } = await serve({ schema: 'quota' + count++, maxStorage: 1000 })
  let revision = 0
  for (let i = 0; i < 20; i++) {
    const [{ remote }] = await push(['docs', 'a', { i, text: 'x'.repeat(300) }, revision])
    revision = remote.revision
    expect((await call('metrics')).bytes).toBeLessThanOrEqual(1000)
  }
  const large = { id: 'big', table: 'docs', key: 'b', value: { text: 'x'.repeat(900) }, revision: 0 }
  expect((await call('push', { operations: [large] })).status).toBe(507)
  expect((await call('pull')).changes).toHaveLength(1)
})

test('documents keep their exact text, and names that Postgres cannot store are rejected', async () => {
  const { call } = await serve({ schema: 'exact' + count++ })
  const value = {
    zero: '\0',
    lone: '\ud800',
    big: 1e300,
    tiny: 5e-324,
    z: 1,
    a: { b: [null, true] },
    'ç"\\': '\u2028',
  }
  const push = (op: object, workspace = '1') =>
    call(
      'push',
      { operations: [{ id: 'x', table: 'docs', key: 'k\0\ud800', value, revision: 0, ...op }] },
      'bia',
      workspace,
    )
  await push({})
  const [{ key, value: stored }] = (await call('pull')).changes
  expect(key).toBe('k\0\ud800')
  expect(JSON.stringify(stored)).toBe(JSON.stringify(value))
  for (const op of [{ id: 'a\0' }, { table: '\ud800' }]) expect((await push(op)).status).toBe(400)
  expect((await push({}, '%00')).status).toBe(400)
})

test('a pull sends pages by size and count, and long rows travel alone', async () => {
  const { push, call } = await serve({ schema: 'pages' + count++, maxPullBytes: 1000, maxPullRows: 3 })
  await push(
    ...['a', 'b', 'c', 'd', 'e', 'f'].map((k, i): [string, string, object] => [
      'docs',
      k,
      { text: 'x'.repeat(i === 1 ? 5000 : i === 3 ? 400 : 10) },
    ]),
  )
  const pages: string[] = []
  let cursor = 0,
    more = true
  while (more) {
    const page = await call('pull', { cursor })
    pages.push(page.changes.map((c: Remote) => c.key).join(''))
    ;({ cursor, more } = page)
  }
  expect(pages).toEqual(['a', 'b', 'cde', 'f'])
  // A page can also end between two reads of the server.
  const [first, second] = [await call('pull', { limit: 1 }), await call('pull', { limit: 1000 })]
  expect([first.changes.length, second.changes.length]).toEqual([1, 1])
})

test('devices send back what a restored database lost', async () => {
  const name = 'restored' + count++
  const { device, push, pull } = await serve({ schema: name })
  await push(['tasks', 'old', { title: 'Old' }])
  const { db, sync } = device()
  await sync.flush()
  const backup = (await pg.query<any>(`SELECT to_json(d)::text AS row FROM ${name}.docs d`)).rows
  await db.tasks.put({ id: 'new', title: 'New', project: 1 })
  await sync.flush()
  await pg.exec(`DELETE FROM ${name}.docs; DELETE FROM ${name}.receipts`)
  for (const { row } of backup)
    await pg.query(
      `INSERT INTO ${name}.docs SELECT * FROM json_populate_record(NULL::${name}.docs, $1::text::json)`,
      [row],
    )
  await pg.exec(`SELECT ${name}.restored()`)
  expect((await pull()).map((c) => c.key)).toEqual(['old'])
  await sync.flush()
  expect((await pull()).map((c) => c.key)).toEqual(['old', 'new'])
  expect(sync.getStatus()).toMatchObject({ pending: 0, conflicts: 0 })
})

// Reads the events of one connection until `stop` is called.
async function listen(http: typeof fetch) {
  const stop = new AbortController()
  const response = await http('http://local/v1?workspace=1&action=events', {
    method: 'POST',
    headers: { authorization: 'Bearer bia' },
    signal: stop.signal,
  })
  const reader = response.body!.getReader()
  clean.push(() => reader.cancel())
  const seen: string[] = []
  void (async () => {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      seen.push(new TextDecoder().decode(value))
    }
  })()
  return seen
}

test('connected devices hear of changes from this server, another one and other programs', async () => {
  const { tables, sql, schema } = await company()
  const one = await serve({ schema, tables })
  const two = await serve({ schema, tables })
  const seen = await listen(one.http)
  await vi.waitFor(() => expect(seen.join('')).toContain('event: ready\nid: 0\n'))
  const [{ remote }] = await two.push(['tasks', 'a', { title: 'A' }])
  await vi.waitFor(() => expect(seen.join('')).toContain(`id: ${remote.revision}\ndata: change`))
  await sql(
    `INSERT INTO app.tasks(id, team_id, title) SELECT 'n' || i, 1, 'N' || i FROM generate_series(1, 20) i`,
  )
  const { revision } = (await one.pull()).at(-1)!
  await vi.waitFor(() => expect(seen.join('')).toContain(`id: ${revision}\ndata: change`))
  const own = await one.push(['tasks', 'own', { title: 'Own' }])
  await vi.waitFor(() => expect(seen.join('')).toContain(`id: ${own[0].remote.revision}\ndata: change`))
  // Many changes of one transaction are one event.
  expect(seen.join('').split('data: change')).toHaveLength(4)
})

test('without notifications the server looks for changes by itself', async () => {
  const { tables, sql, schema } = await company()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  clean.push(() => vi.useRealTimers())
  const { query, transaction } = pg
  const plain: Driver = {
    query: query.bind(pg),
    transaction: transaction.bind(pg) as Driver['transaction'],
  }
  for (const options of [{ pool: plain }, { listen: false }]) {
    const { http } = await serve({ schema, tables, ...options })
    const seen = await listen(http)
    await vi.waitFor(() => expect(seen.join('')).toContain('ready'))
    await sql(
      `INSERT INTO app.tasks(id, team_id, title) VALUES (gen_random_uuid(), 1, gen_random_uuid())`,
    )
    vi.advanceTimersByTime(2000)
    await vi.waitFor(() => expect(seen.join('')).toContain('data: change'))
  }
})

// The interface of `pg` over the one connection of PGlite, which one client has at a time.
function pool() {
  let last: Promise<unknown> = Promise.resolve()
  const clients: any[] = []
  // Codes of errors that the next transactions meet.
  const failures: string[] = []
  async function connect() {
    const before = last
    let free!: () => void
    last = new Promise<void>((resolve) => (free = resolve))
    await before
    const failure = failures.shift()
    let stop: (() => unknown) | undefined
    const client = Object.assign(new EventEmitter(), {
      released: undefined as unknown,
      listening: false,
      async query(text: string, values?: any[]) {
        if (failure && !text.startsWith('BEGIN') && (failure === 'down' || text !== 'ROLLBACK')) {
          // The event comes first. It ends the process if nobody listens.
          if (failure === 'down')
            await new Promise<void>((resolve) =>
              setImmediate(() => {
                resolve()
                client.emit('error', Error(failure))
              }),
            )
          throw Object.assign(Error(failure), { code: failure })
        }
        if (!text.startsWith('LISTEN ')) return pg.query<any>(text, values)
        stop = await pg.listen(JSON.parse(text.slice(7)), (payload) =>
          client.emit('notification', { payload }),
        )
        client.listening = true
        free()
        return { rows: [] }
      },
      release(error?: unknown) {
        if (client.released !== undefined) throw Error('Released twice')
        client.released = error ?? null
        client.listening = false
        client.on('error', () => {})
        void stop?.()
        free()
        // A client that ends says so once more.
        if (error) client.emit('end')
      },
    })
    clients.push(client)
    return client
  }
  async function query(text: string, values?: any[]) {
    const client = await connect()
    client.on('error', () => {})
    try {
      return await client.query(text, values)
    } finally {
      client.release()
    }
  }
  return { connect, query, clients, failures }
}

test.each(['pg', 'postgres'])('the pool of %s works and hears of changes', async (kind) => {
  const { tables, sql, schema } = await company()
  const { connect, query, clients } = pool()
  let connected!: () => void
  const postgres = {
    unsafe: async (text: string, values?: any[]) => (await query(text, values)).rows,
    async reserve() {
      const client = await connect()
      return {
        unsafe: async (text: string, values?: any[]) => (await client.query(text, values)).rows,
        release: () => client.release(),
      }
    },
    async listen(channel: string, notify: (payload: string) => void, again: () => void) {
      const stop = await pg.listen(channel, notify)
      connected = again
      again()
      return { unlisten: async () => void (await stop()) }
    },
  }
  const server = await serve({ schema, tables, pool: kind === 'pg' ? { connect, query } : postgres })
  const seen = await listen(server.http)
  const changes = () => seen.join('').split('data: change').length - 1
  await vi.waitFor(() => expect(seen.join('')).toContain('ready'))
  expect(
    (await server.push(['tasks', 'a', { title: 'A' }], ['tasks', 'b', { title: '' }])).map(
      (a) => a.refused,
    ),
  ).toEqual([undefined, 'tasks_title_check'])
  await vi.waitFor(() => expect(changes()).toBe(1))
  await sql(`UPDATE app.tasks SET title = 'B'`)
  await vi.waitFor(() => expect(changes()).toBe(2))
  // Look again after a lost connection, because nobody listened in between.
  const listener = clients.find((c) => c.listening)
  if (kind === 'pg') listener.emit('error', Error('lost'))
  await pg.exec(`SELECT pg_notify('none', '')`)
  await pg.query(`UPDATE ${schema}.docs SET rev = nextval('${schema}.revisions')`)
  if (kind === 'postgres') connected()
  await vi.waitFor(() => expect(changes()).toBe(3), 3000)
  await server.close()
  await vi.waitFor(() => expect(clients.filter((c) => c.released === undefined)).toEqual([]))
  // Every connection went back once, and only the lost ones with an error.
  if (kind === 'pg') expect(listener.released).toEqual(Error('lost'))
  expect(clients.filter((c) => c.released).length).toBe(kind === 'pg' ? 2 : 0)
})

test('a transaction that lost a race runs again, and a broken connection leaves the pool', async () => {
  const { tables, schema } = await company()
  const { failures, clients, ...rest } = pool()
  const errors: unknown[] = []
  const { push, call } = await serve({
    schema,
    tables,
    pool: rest,
    log: ({ error }) => void (error && errors.push(error)),
  })
  failures.push('40P01', '40001', '55P03')
  expect(await push(['tasks', 'a', { title: 'A' }])).toMatchObject([
    { remote: { value: { title: 'A' } } },
  ])
  expect(errors).toEqual([])
  failures.push(...Array(8).fill('40001'))
  expect((await call('compact')).status).toBe(500)
  expect(errors).toMatchObject([{ code: '40001' }])
  expect(clients.filter((c) => c.released)).toEqual([])
  failures.push('down')
  expect((await call('compact')).status).toBe(500)
  expect(clients.at(-1).released).toMatchObject({ message: 'down' })
  expect((await call('compact')).status).toBe(200)
  // The pool puts a listener of its own on a client that comes back.
  expect(clients.at(-1).listenerCount('error')).toBe(1)
  // Another program can hold a row for longer than a race takes.
  failures.push(...Array(9).fill('55P03'))
  expect((await call('compact')).status).toBe(200)
  // One connection to listen, and one to read the revision.
  failures.push('down', 'down')
  expect((await call('events')).status).toBe(500)
})

test('a server that closes while it connects does not keep the connection', async () => {
  const { schema } = await company()
  const { connect, query, clients } = pool()
  let gate = Promise.resolve(),
    attempts = 0
  const slow = {
    query,
    async connect() {
      attempts++
      await gate
      return connect()
    },
  }
  for (const reconnects of [false, true]) {
    const { http, close } = await serve({ schema, pool: slow })
    let open!: () => void
    const hold = () => void (gate = new Promise((resolve) => (open = resolve)))
    if (!reconnects) hold()
    const seen = await listen(http)
    await vi.waitFor(() => expect(seen.join('')).toContain('ready'))
    if (reconnects) {
      await vi.waitFor(() => expect(clients.some((c) => c.listening)).toBe(true))
      hold()
      const before = attempts
      clients.find((c) => c.listening).emit('end')
      await vi.waitFor(() => expect(attempts).toBe(before + 1), 3000)
    }
    await close()
    open()
    await vi.waitFor(() => expect(clients.at(-1).released).toBe(true))
    expect(clients.filter((c) => c.released === undefined)).toEqual([])
  }
})

test('a client that connects during a change hears of it, and one that leaves early does not stay', async () => {
  const { schema } = await company()
  const { connect, query } = pool()
  let gate = Promise.resolve(),
    open!: () => void,
    reads = 0
  const hold = () => void (gate = new Promise((resolve) => (open = resolve)))
  const {
    http,
    call,
    listen: start,
  } = await serve({
    schema,
    pool: {
      connect,
      async query(text, values) {
        const result = await query(text, values)
        reads++
        await gate
        return result
      },
    },
  })
  const put = async (key: string, workspace: string) => {
    const operations = [{ id: 'early' + key, table: 'docs', key, value: { id: key }, revision: 0 }]
    return (await call('push', { operations }, 'bia', workspace)).results[0].remote.revision
  }
  hold()
  let before = reads
  const waiting = listen(http)
  await vi.waitFor(() => expect(reads).toBeGreaterThan(before))
  // The server knows the revision of this client, and answers after the next change.
  const revision = await put('a', '1')
  open()
  const seen = await waiting
  await vi.waitFor(() => expect(seen.join('')).toContain(`id: ${revision}\ndata: change`))
  expect(seen.join('')).toMatch(/^event: ready\nid: 0\n/)

  const endpoint = await start()
  // Until the announcement of the change above was handled.
  await new Promise((resolve) => setTimeout(resolve, 50))
  hold()
  before = reads
  const left = new AbortController()
  const request = fetch(endpoint + '/v1?workspace=2&action=events', {
    method: 'POST',
    headers: { authorization: 'Bearer ana' },
    signal: left.signal,
  })
  await vi.waitFor(() => expect(reads).toBe(before + 1))
  left.abort()
  await expect(request).rejects.toThrow()
  await new Promise((resolve) => setTimeout(resolve, 30))
  open()
  await put('b', '2')
  await new Promise((resolve) => setTimeout(resolve, 30))
  // The server only looks for changes of workspaces with a client.
  expect(reads).toBe(before + 1)
})

test('a connection that cannot listen makes the server look for changes by itself', async () => {
  const { tables, sql, schema } = await company()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  clean.push(() => vi.useRealTimers())
  const { failures, clients, ...rest } = pool()
  const { http } = await serve({ schema, tables, pool: rest })
  failures.push('0A000')
  const seen = await listen(http)
  await vi.waitFor(() => expect(seen.join('')).toContain('ready'))
  await vi.waitFor(() => expect(clients.filter((c) => c.released)).toHaveLength(1))
  await sql(`INSERT INTO app.tasks(id, team_id, title) VALUES ('a', 1, 'A')`)
  vi.advanceTimersByTime(2000)
  await vi.waitFor(() => expect(seen.join('')).toContain('data: change'))
})
