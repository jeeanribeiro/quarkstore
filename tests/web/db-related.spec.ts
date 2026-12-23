import { test, expect, type Page } from '@playwright/test'
import { build } from 'esbuild'

const bundled = build({
  stdin: {
    contents: 'export * from "@quarkstore/db";export {live} from "@quarkstore/reactive"',
    resolveDir: process.cwd(),
  },
  format: 'iife',
  globalName: 'StorageTest',
  bundle: true,
  write: false,
  tsconfigRaw: {},
})

// Opens the board in a tab. `expected` joins and adds up plain rows, without the library.
async function board(page: Page, name: string) {
  await page.goto('./studio/vanilla.html')
  await page.addScriptTag({ content: (await bundled).outputFiles[0].text })
  await page.evaluate((name) => {
    const { database, table, include, one, list, many, summarize, live } = (window as any).StorageTest
    const db = database(name, {
      version: 1,
      tables: {
        users: table().primaryKey('id'),
        labels: table().primaryKey('id'),
        tasks: table().primaryKey('id').index(['status', 'rank']),
        comments: table().primaryKey('id').index(['task', 'at']),
      },
    })
    const least = 5
    const tasks = db.tasks
      .where({ status: 'open' })
      .orderBy('rank', 'desc')
      .limit(12)
      .filter((task: any, least: number) => task.minutes >= least, least)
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
    db.diagnostics.add(({ type }: { type: string }) => {
      if (type in reads) reads[type as keyof typeof reads]++
    })
    const errors: string[] = []
    const views = [lists, totals].map((view) =>
      view.subscribe({ next() {}, error: (error: Error) => errors.push(String(error)) }),
    )
    const all = () =>
      db.transaction(
        ['users', 'labels', 'tasks', 'comments'],
        async (tx: any) => ({
          users: await tx.users.toArray(),
          labels: await tx.labels.toArray(),
          tasks: await tx.tasks.toArray(),
          comments: await tx.comments.toArray(),
        }),
        { mode: 'readonly' },
      )
    async function expected() {
      const { users, labels, tasks, comments } = await all()
      const user = (id: string) => users.find((u: any) => u.id === id)
      const rows = tasks
        .filter((t: any) => t.status === 'open' && t.minutes >= least)
        .sort((a: any, b: any) => b.rank - a.rank || b.id - a.id)
        .slice(0, 12)
        .map((task: any) => {
          const own = comments.filter((c: any) => c.task === task.id),
            newest = own.sort((a: any, b: any) => b.at - a.at || b.id - a.id)
          return {
            ...task,
            user: user(task.owner),
            labelled: task.labels.flatMap((id: number) => labels.filter((l: any) => l.id === id)),
            latest: newest.slice(0, 2).map((c: any) => ({ ...c, author: user(c.by) })),
            spent: {
              comments: own.length,
              words: own.reduce((n: number, c: any) => n + c.words, 0),
              last: newest[0]?.at,
            },
          }
        })
      const groups = [...new Set(tasks.map((t: any) => t.status))].sort().map((status) => {
        const minutes = tasks.filter((t: any) => t.status === status).map((t: any) => t.minutes)
        return {
          status,
          tasks: minutes.length,
          minutes: minutes.reduce((a: number, b: number) => a + b, 0),
          longest: Math.max(...minutes),
        }
      })
      return { rows, groups }
    }
    // Key order does not matter.
    const text = (value: unknown) =>
      JSON.stringify(value, (_, v) =>
        v && typeof v === 'object' && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
          : v,
      )
    Object.assign(window, {
      db,
      reads,
      // The difference between the live results and the rows of the database, if there is any.
      async difference() {
        const { rows, groups } = await expected()
        for (let wait = 0; wait < 200; wait++) {
          const seen = [lists.getSnapshot().data, totals.getSnapshot().data]
          if (text(seen[0]) === text(rows) && text(seen[1]) === text(groups)) return errors.join()
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
        return text({ list: lists.getSnapshot().data, rows, totals: totals.getSnapshot().data, groups })
      },
      close() {
        for (const view of views) view.unsubscribe()
        db.close()
      },
    })
  }, name)
}
// One step of a repeatable sequence of edits. It touches every table that the live results read.
const step = (page: Page, seed: number) =>
  page.evaluate(async (seed) => {
    const { db } = window as any
    let state = seed * 7919 + 17
    const random = (n: number) => {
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
      () => db.comments.put(comment()),
      () => db.comments.delete(random(80)),
      () =>
        db.tasks
          .where({ status: 'open' })
          .orderBy('rank')
          .limit(3)
          .updateAll({ rank: random(10) }),
      () =>
        db.transaction(['tasks', 'users', 'comments'], async (tx: any) => {
          const row = task()
          await tx.tasks.put(row)
          await tx.comments.put({ ...comment(), task: row.id })
          await tx.users.put({ id: row.owner, name: 'Owner ' + seed })
        }),
    ]
    await edits[random(edits.length)]()
  }, seed)

test('related rows and totals follow the edits of this tab and of another one', async ({
  page,
  context,
}) => {
  const name = 'related-' + crypto.randomUUID(),
    other = await context.newPage()
  await board(page, name)
  await page.evaluate(async () => {
    const { db } = window as any
    const range = (n: number, make: (i: number) => unknown) =>
      Array.from({ length: n }, (_, i) => make(i))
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
  })
  await board(other, name)
  const same = async () => {
    for (const tab of [page, other])
      expect(await tab.evaluate(() => (window as any).difference())).toBe('')
  }
  await same()
  await page.evaluate(() => Object.assign((window as any).reads, { patch: 0, invalidate: 0 }))
  for (let seed = 1; seed <= 24; seed++) {
    // Most edits happen here. Those of the other tab arrive as a message without their rows.
    await step(seed % 4 ? page : other, seed)
    await same()
  }
  const reads = await page.evaluate(() => (window as any).reads)
  // The edits of this tab did not read the lists again.
  expect(reads.patch).toBeGreaterThan(reads.invalidate)
  for (const tab of [other, page]) await tab.evaluate(() => (window as any).close())
  await page.evaluate((name) => void indexedDB.deleteDatabase(name), name)
})

test('large results arrive complete in batches, whatever repeats in an index', async ({ page }) => {
  await page.goto('./studio/vanilla.html')
  await page.addScriptTag({ content: (await bundled).outputFiles[0].text })
  const result = await page.evaluate(async () => {
    const { database, table, include, many, summarize } = (window as any).StorageTest
    const db = database('batches-' + crypto.randomUUID(), {
      version: 1,
      tables: {
        rows: table().primaryKey('id').index('group').index(['group', 'score']),
        scores: table().primaryKey('id'),
      },
    })
    try {
      // Long runs of one index key do not fit into the first batches.
      const rows = Array.from({ length: 3000 }, (_, id) => ({
        id,
        group: id < 1900 ? 'a' : 'b' + (id % 3),
        score: (id * 7) % 11,
        amount: 0.1,
      }))
      await db.rows.bulkPut(rows)
      await db.scores.bulkPut(Array.from({ length: 11 }, (_, id) => ({ id })))
      const ids = (list: { id: number }[]) => list.map((row) => row.id)
      const equal = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i])
      const odd = (row: any) => row.id % 2 === 1
      const order = (list: any[], sign: number) =>
        [...list].sort((a, b) => sign * (a.score - b.score || a.id - b.id))
      const visited: number[] = []
      await db.rows.where({ group: 'a' }).each((row: any) => visited.push(row.id))
      const a = rows.filter((row) => row.group === 'a')
      // No index leads from a score to its rows, so all scores share one pass over the table.
      const scores = await include(db.scores, {
        all: many(db.rows.scan(), 'score'),
        last: many(db.rows.scan().orderBy('id', 'desc').limit(2), 'score'),
        total: many(summarize(db.rows.scan(), { n: 'count' }), 'score'),
      }).toArray()
      return {
        related: scores.map(({ id, all, last, total }: any) => {
          const own = ids(rows.filter((row) => row.score === id))
          return (
            equal(ids(all), own) && equal(ids(last), own.slice(-2).reverse()) && total.n === own.length
          )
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
        totals: await summarize(
          db.rows,
          { n: 'count', sum: { sum: 'amount' } },
          { by: 'group' },
        ).read(),
      }
    } finally {
      db.close()
      indexedDB.deleteDatabase(db.name)
    }
  })
  expect(result).toEqual({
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
  })
})

test('thousands of live queries on one page all keep following', async ({ page, browserName }) => {
  await page.goto('./studio/vanilla.html')
  await page.addScriptTag({ content: (await bundled).outputFiles[0].text })
  // WebKit on Windows answers one IndexedDB request per frame.
  const count = browserName === 'webkit' ? 200 : 3000
  const behind = await page.evaluate(async (count) => {
    const { database, table, live } = (window as any).StorageTest
    const db = database('many-' + crypto.randomUUID(), {
      version: 1,
      tables: { users: table().primaryKey('id') },
    })
    try {
      const names = Array.from({ length: count }, (_, id) => 'User ' + id)
      await db.users.bulkPut(names.map((name, id) => ({ id, name })))
      const shown: string[] = Array(count).fill('')
      const views = names.map((_, id) =>
        live(db.users.where({ id })).subscribe((rows: any[]) => {
          if (rows.length) shown[id] = rows[0].name
        }),
      )
      const late = async () => {
        const missing = () => names.filter((name, id) => shown[id] !== name).length
        for (let wait = 0; wait < 1000 && missing(); wait++)
          await new Promise((resolve) => setTimeout(resolve, 10))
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
      indexedDB.deleteDatabase(db.name)
    }
  }, count)
  expect(behind).toEqual(Array(21).fill(0))
})
