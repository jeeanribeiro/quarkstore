import { expect, test, vi } from 'vitest'
import { database, include, list, many, one, summarize, table } from '../packages/db/src/index'
import { live } from '../packages/reactive/src/index'

// Random commits against every kind of live result. Most of them change the result in memory, so
// after each commit it has to equal what a new read of the same query finds.
type Task = {
  id: number
  status: 'open' | 'done'
  rank: number
  owner?: string
  labels?: number[]
}
type Comment = { id: number; task: number; author: string; at: number; votes?: number }
const make = (name: string) =>
  database(name, {
    version: 1,
    tables: {
      users: table<{ id: string; team: number }>().primaryKey('id').index('team'),
      labels: table<{ id: number; name: string }>().primaryKey('id'),
      tasks: table<Task>()
        .primaryKey('id')
        .index(['status', 'rank'])
        .index('owner')
        .index('labels', { multi: true }),
      comments: table<Comment>().primaryKey('id').index(['task', 'at']),
    },
  })
type DB = ReturnType<typeof make>
type Name = 'users' | 'labels' | 'tasks' | 'comments'
const names: Name[] = ['users', 'labels', 'tasks', 'comments']

// The same seed always gives the same commits.
const random = (seed: number) => {
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
  const int = (n: number) => Math.floor(next() * n)
  return { int, pick: <T>(from: readonly T[]) => from[int(from.length)] }
}
type Random = ReturnType<typeof random>
const people = ['ana', 'bo', 'cy', 'di']
const sample = ({ int, pick }: Random, name: Name): any => {
  if (name === 'users') return { id: pick(people), team: int(3) }
  if (name === 'labels') return { id: int(5), name: 'label ' + int(3) }
  if (name === 'comments')
    return {
      id: int(40),
      task: int(14),
      author: pick(people),
      at: int(6),
      votes: pick([undefined, 1, 2.5, -3]),
    }
  // Owners and labels can be missing, unknown or repeated, and ranks tie.
  return {
    id: int(14),
    status: pick(['open', 'open', 'done']),
    rank: int(5),
    owner: pick([undefined, 'nobody', ...people]),
    labels: pick([undefined, [], Array.from({ length: 1 + int(3) }, () => int(7))]),
  }
}
const queries = {
  list: (db: DB) => db.tasks.where({ status: 'open' }).orderBy('rank').limit(4),
  scan: (db: DB) =>
    db.tasks
      .scan()
      .filter((row, least) => row.rank >= least, 1)
      .orderBy('rank', 'desc'),
  board: (db: DB) =>
    include(db.tasks.where({ status: 'open' }).orderBy('rank').limit(5), {
      user: one(db.users, 'owner'),
      tags: list(db.labels, 'labels'),
      latest: many(db.comments.orderBy('at', 'desc').limit(2), 'task'),
      stats: many(summarize(db.comments, { n: 'count', votes: { sum: 'votes' } }), 'task'),
    }),
  nested: (db: DB) =>
    include(db.users, {
      tasks: many(
        include(db.tasks, {
          tags: list(db.labels, 'labels'),
          comments: many(include(db.comments, { by: one(db.users, 'author') }), 'task'),
        }),
        'owner',
      ),
    }),
  unindexed: (db: DB) =>
    include(db.users, {
      written: many(db.comments.scan().orderBy('at').limit(3), 'author'),
      stats: many(summarize(db.comments.scan(), { n: 'count', last: { max: 'at' } }), 'author'),
    }),
  labelled: (db: DB) => include(db.labels, { tasks: many(db.tasks, 'labels') }),
  totals: (db: DB) =>
    summarize(db.tasks.where({ status: 'open' }), {
      n: 'count',
      first: { min: 'rank' },
      mean: { average: 'rank' },
    }),
  groups: (db: DB) => summarize(db.comments, { n: 'count', votes: { sum: 'votes' } }, { by: 'author' }),
}
const change = (random: Random, tx: any, name: Name) => {
  const { int } = random,
    row = sample(random, name),
    { id, ...patch } = row
  // `tx` is the database or one of its transactions.
  return [
    () => tx[name].put(row),
    () => tx[name].put(row),
    () => tx[name].update(id, patch),
    () => tx[name].update(id, () => (int(3) ? row : null)),
    () => tx[name].delete(id),
    () => tx[name].bulkPut(Array.from({ length: int(5) }, () => sample(random, name))),
  ][int(6)]()
}

test.each([1, 2, 3, 4])(
  'live results equal a new read after any commit, seed %i',
  async (seed) => {
    const source = random(seed),
      { int, pick } = source,
      name = crypto.randomUUID(),
      db = make(name),
      // A second connection of the same page writes too.
      peer = make(name),
      ways = { patch: 0, invalidate: 0 }
    for (const name of names)
      await db[name].bulkPut(Array.from({ length: 12 }, () => sample(source, name)))
    db.diagnostics.add(({ type }) => {
      if (type in ways) ways[type as keyof typeof ways]++
    })
    const followed = Object.entries(queries).map(([name, query]) => {
      const result = live(query(db) as Parameters<typeof live>[0])
      return { name, query, result, sub: result.subscribe({ next: () => {}, error: () => {} }) }
    })
    try {
      for (let step = 0; step < 60; step++) {
        const target = int(4) ? db : peer
        // Some commits arrive while the results still follow the one before.
        const commits = Array.from({ length: pick([1, 1, 1, 3]) }, () =>
          int(4)
            ? change(source, target, pick(names))
            : target.transaction(names, async (tx) => {
                for (let i = 0; i < 4; i++) await change(source, tx, pick(names))
              }),
        )
        await Promise.all(commits)
        for (const { name, query, result } of followed) {
          const rows = query(db) as { toArray?(): Promise<unknown>; read?(): Promise<unknown> },
            fresh = await (rows.toArray?.() ?? rows.read!())
          await vi.waitFor(
            () =>
              expect(result.getSnapshot(), name + ' after commit ' + step).toEqual({
                data: fresh,
                loading: false,
              }),
            5000,
          )
        }
      }
      // Reading everything again would pass as well, but it is not what this test is about.
      expect(ways.patch).toBeGreaterThan(ways.invalidate * 3)
    } finally {
      for (const { sub } of followed) sub.unsubscribe()
      db.close()
      peer.close()
    }
  },
  30_000,
)
