// Related rows, totals and their live results next to Dexie with joins written by hand.
import { database, table, include, one, list, many, summarize } from '@quarkstore/db'
import { live } from '@quarkstore/reactive'
import Dexie, { liveQuery } from 'dexie'

const USERS = 200,
  LABELS = 20,
  // Comments per task.
  COMMENTS = 5
const range = (n, make) => Array.from({ length: n }, (_, i) => make(i))
// A board. Every second task is open and each has an owner, two labels and five comments.
const board = (size) => ({
  users: range(USERS, (i) => ({ id: 'u' + i, name: 'User ' + i, mail: 'user' + i + '@example.com' })),
  labels: range(LABELS, (id) => ({ id, name: 'Label ' + id })),
  tasks: range(size, (id) => ({
    id,
    title: 'Task ' + id,
    status: id % 2 ? 'open' : 'done',
    owner: 'u' + ((id * 7) % USERS),
    labels: [id % LABELS, (id * 3 + 1) % LABELS],
    minutes: id % 60,
    body: 'x'.repeat(120),
  })),
  comments: range(size * COMMENTS, (id) => ({ id, task: id % size, at: id, text: 'y'.repeat(80) })),
})

function quark(name) {
  const db = database(name, {
    version: 1,
    tables: {
      users: table().primaryKey('id'),
      labels: table().primaryKey('id'),
      tasks: table().primaryKey('id').index('status'),
      comments: table().primaryKey('id').index(['task', 'at']),
    },
  })
  const relations = {
    user: one(db.users, 'owner'),
    labelled: list(db.labels, 'labels'),
    comments: many(db.comments, 'task'),
    latest: many(db.comments.orderBy('at', 'desc').limit(2), 'task'),
    count: many(summarize(db.comments, { comments: 'count' }), 'task'),
  }
  const lists = (names, limit) =>
    include(
      db.tasks.where({ status: 'open' }).limit(limit),
      Object.fromEntries(names.map((name) => [name, relations[name]])),
    )
  const totals = summarize(db.tasks, { tasks: 'count', minutes: { sum: 'minutes' } }, { by: 'status' })
  return {
    db,
    read: { index: (names, limit) => lists(names, limit).toArray(), totals: () => totals.read() },
    watch: {
      list: (names, limit) => live(lists(names, limit)),
      totals: () => live(totals),
    },
    close: () => db.close(),
  }
}

function dexie(name, options) {
  // Two ways to join. `index` reads the comments of all tasks at once and groups them. `row` runs
  // one query per task.
  const db = new Dexie(name, options)
  db.version(1).stores({ users: 'id', labels: 'id', tasks: 'id,status', comments: 'id,[task+at]' })
  const unique = (values) => [...new Set(values)]
  const byId = (rows) => new Map(rows.map((row) => [row?.id, row]))
  const of = (id) => db.comments.where('[task+at]').between([id, Dexie.minKey], [id, Dexie.maxKey])
  // Each strategy returns the related value of every task, in order.
  const each = (tasks, read) => Promise.all(tasks.map((task) => read(task.id)))
  const grouped = async (tasks) => {
    const groups = new Map(tasks.map((task) => [task.id, []]))
    const rows = await db.comments
      .where('task')
      .anyOf([...groups.keys()])
      .toArray()
    for (const row of rows) groups.get(row.task).push(row)
    return tasks.map((task) => groups.get(task.id))
  }
  const relations = {
    user: {
      index: async (tasks) => {
        const users = byId(await db.users.bulkGet(unique(tasks.map((task) => task.owner))))
        return tasks.map((task) => users.get(task.owner))
      },
    },
    labelled: {
      index: async (tasks) => {
        const labels = byId(await db.labels.bulkGet(unique(tasks.flatMap((task) => task.labels))))
        return tasks.map((task) => task.labels.map((id) => labels.get(id)))
      },
    },
    comments: {
      index: grouped,
      row: (tasks) => each(tasks, (id) => of(id).toArray()),
    },
    latest: {
      index: async (tasks) => (await grouped(tasks)).map((rows) => rows.slice(-2).reverse()),
      row: (tasks) => each(tasks, (id) => of(id).reverse().limit(2).toArray()),
    },
    count: {
      index: async (tasks) => (await grouped(tasks)).map((rows) => ({ comments: rows.length })),
      row: (tasks) => each(tasks, async (id) => ({ comments: await of(id).count() })),
    },
  }
  const tables = ['tasks', 'users', 'labels', 'comments']
  const lists = (strategy) => (names, limit) =>
    // One transaction, so that a list never mixes two states of the database.
    db.transaction('r', tables, async () => {
      const tasks = await db.tasks.where('status').equals('open').limit(limit).toArray()
      const values = await Promise.all(
        names.map((name) => (relations[name][strategy] ?? relations[name].index)(tasks)),
      )
      return tasks.map((task, i) => {
        const row = { ...task }
        names.forEach((name, j) => (row[name] = values[j][i]))
        return row
      })
    })
  const totals = async () => {
    const groups = new Map()
    await db.tasks.each(({ status, minutes }) => {
      let group = groups.get(status)
      if (!group) groups.set(status, (group = { status, tasks: 0, minutes: 0 }))
      group.tasks++
      group.minutes += minutes
    })
    return [...groups.values()].sort((a, b) => (a.status < b.status ? -1 : 1))
  }
  const loaded = async () => {
    const groups = new Map()
    for (const { status, minutes } of await db.tasks.toArray()) {
      let group = groups.get(status)
      if (!group) groups.set(status, (group = { status, tasks: 0, minutes: 0 }))
      group.tasks++
      group.minutes += minutes
    }
    return [...groups.values()].sort((a, b) => (a.status < b.status ? -1 : 1))
  }
  return {
    db,
    read: { index: lists('index'), row: lists('row'), totals: loaded, each: totals },
    watch: {
      // One query per task for its comments reads several times faster than anyOf().
      list: (names, limit) => liveQuery(() => lists('row')(names, limit)),
      // The list loads its tasks and each card has a live query of its own, as components that load
      // their own data do. The owner and the labels of a task never change here.
      cards: (_, limit) => ({
        subscribe({ next, error }) {
          const open = []
          let rows,
            missing = 0
          const card = (row) => {
            missing++
            let first = true
            const read = async () => {
              const [user, labelled, latest, keys] = await Promise.all([
                db.users.get(row.owner),
                db.labels.bulkGet(row.labels),
                of(row.id).reverse().limit(2).toArray(),
                // A live count() runs again after every write to its table. The keys do not.
                of(row.id).primaryKeys(),
              ])
              return { user, labelled, latest, count: { comments: keys.length } }
            }
            const query = liveQuery(() => db.transaction('r', ['users', 'labels', 'comments'], read))
            open.push(
              query.subscribe({
                next: (value) => {
                  Object.assign(row, value)
                  if (first) missing--
                  first = false
                  if (!missing) next(rows)
                },
                error,
              }),
            )
          }
          const tasks = liveQuery(() => db.tasks.where('status').equals('open').limit(limit).toArray())
          open.push(
            tasks.subscribe({
              next: (found) => {
                if (rows) found.forEach((task, i) => Object.assign(rows[i], task))
                else {
                  rows = found.map((task) => ({ ...task }))
                  rows.forEach(card)
                }
                if (!missing) next(rows)
              },
              error,
            }),
          )
          return { unsubscribe: () => open.forEach((query) => query.unsubscribe()) }
        },
      }),
      totals: () => liveQuery(loaded),
    },
    close: () => db.close(),
  }
}

// A live result with a promise for the first one that passes a test.
function follow(source) {
  let value, waiting
  const subscription = source.subscribe({
    next: (next) => {
      value = next
      if (waiting?.test(next)) waiting.resolve(next)
    },
    error: (error) => waiting?.reject(error),
  })
  return {
    until: (test) =>
      new Promise((resolve, reject) => {
        waiting = { test, resolve, reject }
        if (value !== undefined && test(value)) resolve(value)
      }),
    current: () => value,
    stop: () => subscription.unsubscribe(),
  }
}
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b))
const sorted = (value) =>
  Array.isArray(value)
    ? value.map(sorted)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, sorted(value[key])]),
        )
      : value

export async function bench(size, pairs) {
  if (size < 200) throw Error('Expected at least 200 tasks')
  const suffix = '-' + size + '-' + Date.now(),
    apps = {
      quark: quark('related-quark' + suffix),
      dexie: dexie('related-dexie' + suffix),
      immutable: dexie('related-immutable' + suffix, { cache: 'immutable' }),
    },
    data = board(size),
    samples = {}
  // Every provider takes each position and follows each other one equally often. A pause lets the
  // work that one of them left behind finish before the next starts.
  const compare = async (operation, count, runs) => {
    const names = Object.keys(runs),
      series = (samples[operation] = Object.fromEntries(names.map((name) => [name, []])))
    for (let i = -3; i < count; i++) {
      const turn = i + 3,
        order = names.map((_, j) => names[(turn + j) % names.length])
      if (Math.floor(turn / names.length) % 2) order.reverse()
      for (const name of order) {
        await new Promise((resolve) => setTimeout(resolve, 5))
        let timer
        const stuck = new Promise((_, reject) => {
          timer = setTimeout(reject, 30000, Error(name + ' never finished ' + operation))
        })
        const elapsed = await Promise.race([runs[name](i), stuck])
        clearTimeout(timer)
        if (i >= 0) series[name].push(Math.max(0.001, elapsed))
      }
    }
  }
  const timed = (work, check) => async (i) => {
    const start = performance.now(),
      value = await work(i),
      elapsed = performance.now() - start
    check?.(value)
    return elapsed
  }
  try {
    for (const { db } of Object.values(apps))
      for (const [name, rows] of Object.entries(data)) await db[name].bulkPut(rows)
    const { quark: q, dexie: d, immutable } = apps
    const everything = ['user', 'labelled', 'latest', 'count']
    for (const limit of [50, size / 2]) {
      const count = limit > 50 ? Math.ceil(pairs / 2) : pairs
      for (const names of [['user'], ['labelled'], ['comments'], ['latest'], ['count'], everything]) {
        const expected = await q.read.index(names, limit),
          check = (rows) => {
            if (rows.length !== limit) throw Error('Short list')
          }
        const runs = {
          quark: timed(() => q.read.index(names, limit), check),
          dexie: timed(() => d.read.index(names, limit), check),
        }
        if (names.some((name) => !['user', 'labelled'].includes(name)))
          runs.dexieRow = timed(() => d.read.row(names, limit), check)
        for (const strategy of ['index', 'row'])
          if (!same(await d.read[strategy](names, limit), expected))
            throw Error('Different results for ' + names)
        await compare('read ' + (names === everything ? 'all' : names) + ' ' + limit, count, runs)
      }
    }
    if (!same(await q.read.totals(), await d.read.totals())) throw Error('Different totals')
    await compare('read totals', pairs, {
      quark: timed(() => q.read.totals()),
      dexie: timed(() => d.read.totals()),
      dexieEach: timed(() => d.read.each()),
    })
    // From the subscription to the first complete list.
    const load = (app, kind, limit) => async () => {
      const start = performance.now(),
        view = follow(app.watch[kind](everything, limit))
      await view.until((rows) => rows.length === limit)
      const elapsed = performance.now() - start
      view.stop()
      return elapsed
    }
    // The live queries of the cards all look at every commit. Measure them without the other lists.
    const setups = [
      ['live', { quark: [q, 'list'], dexie: [d, 'list'], immutable: [immutable, 'list'] }],
      ['cards', { quark: [q, 'list'], dexieCards: [d, 'cards'] }],
    ]
    for (const [round, [label, sources]] of setups.entries())
      for (const limit of [50, size / 2]) {
        const count = limit > 50 ? Math.ceil(pairs / 2) : pairs
        await compare(
          label + ' first ' + limit,
          count,
          Object.fromEntries(
            Object.entries(sources).map(([name, [app, kind]]) => [name, load(app, kind, limit)]),
          ),
        )
        const views = Object.entries(sources).map(([name, [app, kind]]) => [
          name,
          app,
          follow(app.watch[kind](everything, limit)),
        ])
        const change = (work, test) =>
          Object.fromEntries(
            views.map(([name, { db }, view]) => [
              name,
              async (i) => {
                const { comments } = view.current()[1].count,
                  seen = view.until((rows) => test(rows, i, comments)),
                  start = performance.now()
                await work(db, i)
                await seen
                return performance.now() - start
              },
            ]),
          )
        for (const [, , view] of views) await view.until((rows) => rows.length === limit)
        const mark = label + limit + ':'
        await compare(
          label + ' title ' + limit,
          count,
          change(
            (db, i) => db.tasks.update(3, { title: mark + i }),
            (rows, i) => rows[1].title === mark + i,
          ),
        )
        await compare(
          label + ' user ' + limit,
          count,
          change(
            (db, i) => db.users.update('u21', { name: mark + i }),
            (rows, i) => rows.every((row) => row.owner !== 'u21' || row.user.name === mark + i),
          ),
        )
        await compare(
          label + ' comment ' + limit,
          count,
          change(
            (db, i) =>
              db.comments.put({
                id: mark + i,
                task: 3,
                at: 1e6 * (limit + 1000 * round) + i,
                text: 'new',
              }),
            (rows, i, comments) =>
              rows[1].latest[0].id === mark + i && rows[1].count.comments === comments + 1,
          ),
        )
        const expected = await q.read.index(everything, limit)
        for (const [name, , view] of views) {
          // The last card may still be on its way.
          for (let i = 0; i < 100 && !same(view.current(), expected); i++)
            await new Promise((resolve) => setTimeout(resolve, 10))
          if (!same(view.current(), expected)) throw Error('Different live list in ' + name)
          view.stop()
        }
      }
    const views = Object.entries({ quark: q, dexie: d, immutable }).map(([name, app]) => [
      name,
      app,
      follow(app.watch.totals()),
    ])
    for (const [, , view] of views) await view.until((groups) => groups.length === 2)
    await compare(
      'live totals',
      pairs,
      Object.fromEntries(
        views.map(([name, { db }, view]) => [
          name,
          async (i) => {
            const before = view.current()[1].minutes,
              seen = view.until((groups) => groups[1].minutes !== before),
              start = performance.now()
            await db.tasks.update(5, { minutes: 1000 + i })
            await seen
            return performance.now() - start
          },
        ]),
      ),
    )
    const [first, ...others] = views.map(([, , view]) => view.current())
    if (!others.every((groups) => same(groups, first))) throw Error('Different live totals')
    for (const [, , view] of views) view.stop()
    return { size, samples }
  } finally {
    for (const app of Object.values(apps)) app.close()
  }
}
