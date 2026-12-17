import * as db from '@quarkstore/db'
import { live } from '@quarkstore/reactive'
import * as previous from 'quarkstore-before'
import { live as oldLive } from 'quarkstore-before-live'

const row = (id, title = 'initial') => ({
  id,
  title,
  status: id % 2 ? 'open' : 'done',
  updated: id,
})
async function make(name, api, subscribe, size) {
  const store = api.database(name + size, {
    version: 1,
    tables: { tasks: api.table().primaryKey('id').index(['status', 'updated']) },
  })
  await store.tasks.bulkPut(Array.from({ length: size }, (_, i) => row(i)))
  const query = store.tasks.where({ status: 'open' }).orderBy('updated').limit(50)
  const view = subscribe(query)
  const counts = { patch: 0, invalidate: 0, notifications: 0 }
  store.diagnostics.add(({ type }) => {
    if (type === 'invalidate' || type === 'patch') counts[type]++
  })
  let signal
  const next = () =>
    new Promise((resolve, reject) => {
      signal = { resolve, reject }
    })
  const ready = next()
  const listeners = Array.from({ length: 10 }, () =>
    view.subscribe({
      next: (rows) => {
        counts.notifications++
        if (rows.length !== 50) signal.reject(Error('Short result'))
        else signal.resolve()
      },
      error: (e) => signal.reject(e),
    }),
  )
  await ready
  return {
    counts,
    async measure(kind, title) {
      const before = { ...counts },
        refreshed = next()
      const start = performance.now()
      if (kind === 'one') await store.tasks.put(row(1, title))
      else if (kind === 'two') await store.tasks.bulkPut([row(1, title), row(3, title)])
      else await store.tasks.bulkPut([row(2, title), row(4, title)])
      if (kind !== 'irrelevant' || counts.invalidate > before.invalidate) await refreshed
      const latency = performance.now() - start
      const data = view.getSnapshot().data
      if (
        data.length !== 50 ||
        data.some((r, i) => r.id !== i * 2 + 1) ||
        (kind !== 'irrelevant' && data[0].title !== title) ||
        (kind === 'two' && data[1].title !== title)
      )
        throw Error('Stale result after ' + kind)
      if (
        counts.notifications - before.notifications !==
        (kind === 'irrelevant' && counts.invalidate === before.invalidate ? 0 : 10)
      )
        throw Error('Expected one complete publication per listener at most')
      return Math.max(0.001, latency)
    },
    close() {
      for (const s of listeners) s.unsubscribe()
      store.close()
    },
  }
}
export async function bench(size, pairs) {
  if (size < 100) throw Error('Expected at least 100 rows')
  const apps = {
    quark: await make('quark', db, live, size),
    previous: await make('previous', previous, oldLive, size),
  }
  const samples = {},
    changes = {}
  try {
    for (const kind of ['one', 'two', 'irrelevant']) {
      const series = (samples[kind] = { quark: [], previous: [] })
      for (let i = -4; i < pairs; i++) {
        if (!i)
          for (const { counts } of Object.values(apps))
            for (const key of Object.keys(counts)) counts[key] = 0
        for (const name of i % 2 ? ['quark', 'previous'] : ['previous', 'quark']) {
          const elapsed = await apps[name].measure(kind, kind + i)
          if (i >= 0) series[name].push(elapsed)
        }
      }
      changes[kind] = { quark: { ...apps.quark.counts }, previous: { ...apps.previous.counts } }
    }
    return { size, samples, changes }
  } finally {
    for (const app of Object.values(apps)) app.close()
  }
}
