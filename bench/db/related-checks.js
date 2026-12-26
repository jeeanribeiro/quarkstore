// Related rows, totals and live results next to the same answers from plain rows. The browser tests
// and the phone page run the same cases.
import { database, include, list, many, one, summarize, table } from '@quarkstore/db'
import { live } from '@quarkstore/reactive'

const range = (n, make) => Array.from({ length: n }, (_, i) => make(i))
const pause = () => new Promise((resolve) => setTimeout(resolve, 10))
// Key order does not matter.
const text = (value) =>
  JSON.stringify(value, (_, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  )

export const openBoard = (name) =>
  database(name, {
    version: 1,
    tables: {
      users: table().primaryKey('id'),
      labels: table().primaryKey('id'),
      tasks: table().primaryKey('id').index(['status', 'rank']),
      comments: table().primaryKey('id').index(['task', 'at']),
    },
  })

// Some tasks name an owner or a label that does not exist.
export async function fillBoard(db) {
  await db.users.bulkPut(range(5, (i) => ({ id: 'u' + i, name: 'User ' + i })))
  await db.labels.bulkPut(range(5, (id) => ({ id, name: 'Label ' + id })))
  await db.tasks.bulkPut(
    range(30, (id) => ({
      id,
      title: 'Task ' + id,
      status: id % 3 ? 'open' : 'done',
      rank: id % 7,
      minutes: id,
      owner: 'u' + (id % 6),
      labels: [id % 6, (id + 1) % 6],
    })),
  )
  await db.comments.bulkPut(
    range(60, (id) => ({ id, task: id % 30, at: id % 50, by: 'u' + (id % 6), words: id % 9 })),
  )
}

// Follows a list with its related rows and the totals of all tasks.
export function watchBoard(db) {
  const least = 5
  const tasks = db.tasks
    .where({ status: 'open' })
    .orderBy('rank', 'desc')
    .limit(12)
    .filter((task, least) => task.minutes >= least, least)
  const lists = live(
    include(tasks, {
      user: one(db.users, 'owner'),
      labelled: list(db.labels, 'labels'),
      latest: many(
        include(db.comments.orderBy('at', 'desc').limit(2), { author: one(db.users, 'by') }),
        'task',
      ),
      spent: many(
        summarize(db.comments, { comments: 'count', words: { sum: 'words' }, last: { max: 'at' } }),
        'task',
      ),
    }),
  )
  const totals = live(
    summarize(
      db.tasks,
      { tasks: 'count', minutes: { sum: 'minutes' }, longest: { max: 'minutes' } },
      { by: 'status' },
    ),
  )
  const reads = { patch: 0, invalidate: 0 }
  db.diagnostics.add(({ type }) => {
    if (type in reads) reads[type]++
  })
  const errors = []
  const views = [lists, totals].map((view) =>
    view.subscribe({ next() {}, error: (error) => errors.push(String(error)) }),
  )
  // Joins and adds up plain rows, without the library.
  async function expected() {
    const { users, labels, tasks, comments } = await db.transaction(
      ['users', 'labels', 'tasks', 'comments'],
      async (tx) => ({
        users: await tx.users.toArray(),
        labels: await tx.labels.toArray(),
        tasks: await tx.tasks.toArray(),
        comments: await tx.comments.toArray(),
      }),
      { mode: 'readonly' },
    )
    const user = (id) => users.find((u) => u.id === id)
    const rows = tasks
      .filter((t) => t.status === 'open' && t.minutes >= least)
      .sort((a, b) => b.rank - a.rank || b.id - a.id)
      .slice(0, 12)
      .map((task) => {
        const own = comments.filter((c) => c.task === task.id),
          newest = own.sort((a, b) => b.at - a.at || b.id - a.id)
        return {
          ...task,
          user: user(task.owner),
          labelled: task.labels.flatMap((id) => labels.filter((l) => l.id === id)),
          latest: newest.slice(0, 2).map((c) => ({ ...c, author: user(c.by) })),
          spent: {
            comments: own.length,
            words: own.reduce((n, c) => n + c.words, 0),
            last: newest[0]?.at,
          },
        }
      })
    const groups = [...new Set(tasks.map((t) => t.status))].sort().map((status) => {
      const minutes = tasks.filter((t) => t.status === status).map((t) => t.minutes)
      return {
        status,
        tasks: minutes.length,
        minutes: minutes.reduce((a, b) => a + b, 0),
        longest: Math.max(...minutes),
      }
    })
    return { rows, groups }
  }
  return {
    reads,
    // The difference between the live results and the rows of the database, if there is any.
    async difference() {
      const { rows, groups } = await expected()
      for (let wait = 0; wait < 200; wait++) {
        const seen = [lists.getSnapshot().data, totals.getSnapshot().data]
        if (text(seen[0]) === text(rows) && text(seen[1]) === text(groups)) return errors.join()
        await pause()
      }
      return text({ list: lists.getSnapshot().data, rows, totals: totals.getSnapshot().data, groups })
    },
    close() {
      for (const view of views) view.unsubscribe()
      db.close()
    },
  }
}

// One step of a repeatable sequence of edits. It touches every table that the live results read.
export async function editBoard(db, seed) {
  let state = seed * 7919 + 17
  const random = (n) => {
    state = (state * 48271) % 2147483647
    return state % n
  }
  const user = () => 'u' + random(6)
  const task = (id = random(40)) => ({
    id,
    title: 'Task ' + seed,
    status: ['open', 'open', 'done'][random(3)],
    rank: random(10),
    minutes: random(30),
    owner: user(),
    labels: [random(6), random(6)],
  })
  const comment = (id = random(80)) => ({
    id,
    task: random(40),
    at: random(50),
    by: user(),
    words: random(9),
  })
  const edits = [
    () => db.tasks.put(task()),
    () => db.tasks.update(random(40), { minutes: random(30), owner: user() }),
    () => db.tasks.delete(random(40)),
    () => db.users.put({ id: user(), name: 'User ' + seed }),
    () => db.users.delete(user()),
    () => db.labels.put({ id: random(6), name: 'Label ' + seed }),
    // The longest task of all gives its group another maximum.
    () =>
      db.transaction(['tasks'], async (tx) => {
        const rows = await tx.tasks.toArray(),
          longest = rows.reduce((a, b) => (b.minutes > a.minutes ? b : a))
        await tx.tasks.update(longest.id, { minutes: 0 })
      }),
    () => db.comments.put(comment()),
    () => db.comments.delete(random(80)),
    () =>
      db.tasks
        .where({ status: 'open' })
        .orderBy('rank')
        .limit(3)
        .updateAll({ rank: random(10) }),
    () =>
      db.transaction(['tasks', 'users', 'comments'], async (tx) => {
        const row = task()
        await tx.tasks.put(row)
        await tx.comments.put({ ...comment(), task: row.id })
        await tx.users.put({ id: row.owner, name: 'Owner ' + seed })
      }),
  ]
  await edits[random(edits.length)]()
}

// Reads that need several batches. Returns what the library answered and what plain rows give.
export async function readBatches(name) {
  const db = database(name, {
    version: 1,
    tables: {
      rows: table().primaryKey('id').index('group').index(['group', 'score']),
      scores: table().primaryKey('id'),
    },
  })
  try {
    // Long runs of one index key do not fit into the first batches.
    const rows = range(3000, (id) => ({
      id,
      group: id < 1900 ? 'a' : 'b' + (id % 3),
      score: (id * 7) % 11,
      // Long runs of one value, so that some results are full long before the others.
      level: Math.floor(Math.sqrt(id)) % 11,
      amount: 0.1,
    }))
    await db.rows.bulkPut(rows)
    await db.scores.bulkPut(range(11, (id) => ({ id })))
    const ids = (list) => list.map((row) => row.id)
    const equal = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
    const odd = (row) => row.id % 2 === 1
    const order = (list, sign) => [...list].sort((a, b) => sign * (a.score - b.score || a.id - b.id))
    const visited = []
    await db.rows.where({ group: 'a' }).each((row) => visited.push(row.id))
    const a = rows.filter((row) => row.group === 'a')
    // No index leads from a score to its rows, so all scores share one pass over the table.
    const scores = await include(db.scores, {
      all: many(db.rows.scan(), 'score'),
      last: many(db.rows.scan().orderBy('id', 'desc').limit(2), 'level'),
      total: many(summarize(db.rows.scan(), { n: 'count' }), 'score'),
    }).toArray()
    const result = {
      related: scores.map(({ id, all, last, total }) => {
        const own = ids(rows.filter((row) => row.score === id)),
          newest = ids(rows.filter((row) => row.level === id)).slice(-2)
        return equal(ids(all), own) && equal(ids(last), newest.reverse()) && total.n === own.length
      }),
      visited: equal(visited, ids(a)),
      filtered: equal(ids(await db.rows.filter(odd).toArray()), ids(rows.filter(odd))),
      ascending: equal(
        ids(await db.rows.where({ group: 'a' }).orderBy('score').filter(odd).toArray()),
        ids(order(a.filter(odd), 1)),
      ),
      descending: equal(
        ids(await db.rows.where({ group: 'a' }).orderBy('score', 'desc').filter(odd).toArray()),
        ids(order(a.filter(odd), -1)),
      ),
      limited: ids(
        await db.rows.where({ group: 'a' }).orderBy('score', 'desc').filter(odd).limit(3).toArray(),
      ),
      totals: await summarize(db.rows, { n: 'count', sum: { sum: 'amount' } }, { by: 'group' }).read(),
    }
    const expected = {
      related: Array(11).fill(true),
      visited: true,
      filtered: true,
      ascending: true,
      descending: true,
      limited: [1895, 1873, 1851],
      totals: [
        { group: 'a', n: 1900, sum: 190 },
        { group: 'b0', n: 366, sum: 36.6 },
        { group: 'b1', n: 367, sum: 36.7 },
        { group: 'b2', n: 367, sum: 36.7 },
      ],
    }
    return { result, expected }
  } finally {
    db.close()
    indexedDB.deleteDatabase(name)
  }
}

// Many live queries on one page. Returns how many were behind at the start and after each edit.
export async function followMany(name, count) {
  const db = database(name, { version: 1, tables: { users: table().primaryKey('id') } })
  try {
    const names = range(count, (id) => 'User ' + id)
    await db.users.bulkPut(names.map((name, id) => ({ id, name })))
    const shown = Array(count).fill('')
    const views = names.map((_, id) =>
      live(db.users.where({ id })).subscribe((rows) => {
        if (rows.length) shown[id] = rows[0].name
      }),
    )
    const late = async () => {
      const missing = () => names.filter((name, id) => shown[id] !== name).length
      for (let wait = 0; wait < 1000 && missing(); wait++) await pause()
      return missing()
    }
    const behind = [await late()]
    for (let i = 0; i < 20; i++) {
      // The oldest query, the newest one and others in between.
      const id = Math.round(((i % 5) / 4) * (count - 1))
      names[id] = 'Edit ' + i
      await db.users.update(id, { name: names[id] })
      behind.push(await late())
    }
    for (const view of views) view.unsubscribe()
    return behind
  } finally {
    db.close()
    indexedDB.deleteDatabase(name)
  }
}
