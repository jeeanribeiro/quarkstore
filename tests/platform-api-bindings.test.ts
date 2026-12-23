// @vitest-environment jsdom
import { expect, test, vi } from 'vitest'
import { StrictMode, createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { hydrateRoot } from 'react-dom/client'
import { ref, effectScope, nextTick } from 'vue'
import { derived, writable } from 'svelte/store'
import { database, include, many, summarize, table } from '../packages/db/src/index'
import { attachDevtools } from '../packages/devtools/src/index'
import { live } from '../packages/reactive/src/index'
import { useQuery, useLive } from '../packages/react/src/index'
import * as vue from '../packages/vue/src/index'
import * as svelte from '../packages/svelte/src/index'
const make = async () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: { tasks: table<{ id: number; status: string }>().primaryKey('id').index('status') },
  })
  await db.tasks.bulkPut(['a', 'b', 'c'].map((status, id) => ({ id, status })))
  let active = 0
  db.diagnostics.add((e) => {
    if (e.type === 'subscribe') active++
    if (e.type === 'unsubscribe') active--
  })
  const query = (status: string) => db.tasks.where({ status })
  const value = (status: string) =>
    live(db, ['tasks'], async (tx) => (await tx.tasks.where({ status }).first())?.id)
  return { db, active: () => active, query, value }
}

test('React hydration, Strict Mode, disabled and rapidly changing filters retain only committed rows', async () => {
  const { db, active, query, value } = await make()
  const host = document.createElement('main'),
    seen: string[] = [],
    values: unknown[] = []
  function View({ status }: { status: string | null }) {
    const q = status === null ? null : query(status)
    const rows = useQuery(q, { keepPrevious: true }),
      normal = useQuery(q)
    const selected = useLive(() => value(status ?? 'a'), [status])
    const kept = useLive(() => value(status ?? 'a'), [status], { keepPrevious: true })
    values.push([status, kept.loading, kept.data, selected.data])
    const text = [
      status,
      rows.loading,
      rows.data.map((r) => r.status),
      normal.data.length,
      selected.data,
    ].join('/')
    seen.push(text)
    return createElement('p', null, text)
  }
  const tree = (status: string | null) => createElement(StrictMode, {}, createElement(View, { status }))
  host.innerHTML = renderToString(tree(null))
  expect(host.textContent).toBe('/false//0/')
  expect(active()).toBe(0)
  const root = hydrateRoot(host, tree(null))
  try {
    await vi.waitFor(() => expect(host.textContent).toBe('/false//0/0'))
    expect(active()).toBe(2)
    root.render(tree('a'))
    await vi.waitFor(() => expect(host.textContent).toBe('a/false/a/1/0'))
    await vi.waitFor(() => expect(values).toContainEqual(['a', false, 0, 0]))
    root.render(tree('b'))
    await vi.waitFor(() => expect(host.textContent).toBe('b/false/b/1/1'))
    expect(values).toContainEqual(['b', true, 0, undefined])
    await vi.waitFor(() => expect(values).toContainEqual(['b', false, 1, 1]))
    expect(seen).toContain('b/true/a/0/')
    expect(seen.filter((v) => v.startsWith('b/true/')).every((v) => v.startsWith('b/true/a/'))).toBe(
      true,
    )
    root.render(tree('a'))
    root.render(tree('c'))
    await vi.waitFor(() => expect(host.textContent).toBe('c/false/c/1/2'))
    expect(active()).toBe(3)
    root.render(tree(null))
    await vi.waitFor(() => expect(host.textContent).toBe('/false//0/0'))
    expect(active()).toBe(2)
  } finally {
    root.unmount()
    db.close()
  }
  expect(active()).toBe(0)
})

test('Vue tracks a getter and disposes the old query and live computation', async () => {
  const { db, active, query, value } = await make()
  const status = ref('a'),
    scope = effectScope()
  const { rows, selected, kept } = scope.run(() => ({
    rows: vue.useQuery(() => (status.value ? query(status.value) : false), { keepPrevious: true }),
    selected: vue.useLive(() => value(status.value)),
    kept: vue.useLive(() => value(status.value), { keepPrevious: true }),
  }))!
  try {
    await vi.waitFor(() => {
      expect(rows.data.value[0]?.id).toBe(0)
      expect(selected.data.value).toBe(0)
      expect(kept.data.value).toBe(0)
    })
    status.value = 'b'
    await nextTick()
    expect(rows.loading.value).toBe(true)
    expect(selected.data.value).toBeUndefined()
    expect(kept.loading.value).toBe(true)
    expect(kept.data.value).toBe(0)
    expect(rows.data.value[0]?.id).toBe(0)
    await vi.waitFor(() => {
      expect(rows.data.value[0]?.id).toBe(1)
      expect(selected.data.value).toBe(1)
      expect(kept.data.value).toBe(1)
      expect(kept.loading.value).toBe(false)
    })
    status.value = ''
    await nextTick()
    expect(rows.loading.value).toBe(false)
    expect(rows.data.value).toEqual([])
    status.value = 'c'
    await vi.waitFor(() => expect(rows.data.value[0]?.id).toBe(2))
  } finally {
    scope.stop()
    db.close()
  }
  expect(active()).toBe(0)
})

test('Svelte tracks derived inputs, switches to idle and releases both subscriptions', async () => {
  const { db, active, query, value } = await make()
  const status = writable('a')
  const rows = svelte.createQuery(
    derived(status, (s) => (s ? query(s) : undefined)),
    { keepPrevious: true },
  )
  const source = derived(status, value)
  const selected = svelte.useLive(source)
  const kept = svelte.useLive(source, { keepPrevious: true })
  const snapshots: unknown[] = []
  const release = kept.subscribe((s) => snapshots.push([s.loading, s.data]))
  const states: string[] = [],
    seen: (number | undefined)[] = []
  const stop = rows.subscribe((s) => states.push(s.loading + '/' + s.data.map((r) => r.status)))
  const off = selected.subscribe((s) => seen.push(s.data))
  try {
    await vi.waitFor(() => {
      expect(states.at(-1)).toBe('false/a')
      expect(seen.at(-1)).toBe(0)
      expect(snapshots.at(-1)).toEqual([false, 0])
    })
    status.set('b')
    expect(states.at(-1)).toBe('true/a')
    expect(seen.at(-1)).toBeUndefined()
    expect(snapshots.at(-1)).toEqual([true, 0])
    await vi.waitFor(() => {
      expect(states.at(-1)).toBe('false/b')
      expect(seen.at(-1)).toBe(1)
      expect(snapshots.at(-1)).toEqual([false, 1])
    })
    status.set('')
    expect(states.at(-1)).toBe('false/')
    status.set('c')
    await vi.waitFor(() => expect(states.at(-1)).toBe('false/c'))
  } finally {
    stop()
    off()
    release()
    db.close()
  }
  expect(active()).toBe(0)
})

test('DevTools explains interval merging and empty membership without exporting filter values', async () => {
  const { db } = await make()
  const panel = attachDevtools(db)
  const view = panel.host.shadowRoot!
  try {
    const q = db.tasks.anyOf('status', ['private', 'other']).orderBy('id')
    expect(panel.explain(q)).toEqual(q.explain())
    expect(view.textContent).toContain('one interval per distinct status')
    expect(view.textContent).toContain('each row once')
    expect(JSON.stringify(panel.report())).not.toContain('private')
    panel.explain(db.tasks.anyOf('status', []))
    expect(view.textContent).toContain('matches no rows')
  } finally {
    panel.destroy()
    db.close()
  }
})

const store = async () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: {
      tasks: table<{ id: number; status: string }>().primaryKey('id').index('status'),
      notes: table<{ id: number; task: number }>().primaryKey('id').index('task'),
    },
  })
  await db.tasks.bulkPut(['a', 'a', 'b'].map((status, id) => ({ id, status })))
  await db.notes.bulkPut([0, 0, 2].map((task, id) => ({ id, task })))
  const total = (status: string) => summarize(db.tasks.where({ status }), { n: 'count' })
  const rows = (status: string) =>
    include(db.tasks.where({ status }), { notes: many(db.notes, 'task') })
  return { db, total, rows }
}

test('React follows a summary and an included query without a dependency list', async () => {
  const { db, total, rows } = await store()
  const host = document.createElement('main'),
    seen: string[] = []
  let renders = 0
  function View({ status }: { status: string | null }) {
    renders++
    // Both are new objects on every render.
    const count = useLive(status !== null && total(status)),
      kept = useLive(status === null ? null : total(status), { keepPrevious: true })
    const { data } = useQuery(status === null ? null : rows(status))
    const text = [count.data?.n, kept.data?.n, data.map((r) => r.id + ':' + r.notes.length)].join('/')
    seen.push(text)
    return createElement('p', null, text)
  }
  const tree = (status: string | null) => createElement(View, { status })
  host.innerHTML = renderToString(tree('a'))
  expect(host.textContent).toBe('//')
  const root = hydrateRoot(host, tree('a'))
  try {
    await vi.waitFor(() => expect(host.textContent).toBe('2/2/0:2,1:0'))
    const before = renders
    await db.notes.add({ id: 9, task: 1 })
    await vi.waitFor(() => expect(host.textContent).toBe('2/2/0:2,1:1'))
    expect(renders).toBe(before + 1)
    root.render(tree('b'))
    await vi.waitFor(() => expect(host.textContent).toBe('1/1/2:1'))
    expect(seen).toContain('/2/')
    root.render(tree(null))
    await vi.waitFor(() => expect(host.textContent).toBe('//'))
  } finally {
    root.unmount()
    db.close()
  }
})

test('Vue and Svelte follow summaries and included queries', async () => {
  const { db, total, rows } = await store()
  const status = ref('a'),
    scope = effectScope()
  const { count, fixed, list } = scope.run(() => ({
    count: vue.useLive(() => (status.value ? total(status.value) : null), { keepPrevious: true }),
    fixed: vue.useLive(total('b')),
    list: vue.useQuery(() => rows(status.value)),
  }))!
  const filter = writable('a')
  const counts: unknown[] = [],
    notes: unknown[] = [],
    idle: unknown[] = []
  const stops = [
    svelte
      .useLive(derived(filter, (value) => (value ? total(value) : null)))
      .subscribe((s) => counts.push(s.data?.n)),
    svelte.useLive(total('b')).subscribe((s) => counts.push(s.data?.n)),
    svelte.useLive(null).subscribe((s) => idle.push(s)),
    svelte.createQuery(rows('a')).subscribe((s) => notes.push(s.data.map((r) => r.notes.length))),
  ]
  try {
    await vi.waitFor(() => {
      expect([count.data.value?.n, fixed.data.value?.n]).toEqual([2, 1])
      expect(list.data.value.map((r) => r.notes.length)).toEqual([2, 0])
      expect(counts).toEqual(expect.arrayContaining([2, 1]))
      expect(notes.at(-1)).toEqual([2, 0])
    })
    await db.transaction(['tasks', 'notes'], (tx) => {
      tx.tasks.add({ id: 5, status: 'b' })
      tx.notes.delete(0)
    })
    expect(fixed.data.value).toEqual({ n: 2 })
    expect(counts.at(-1)).toBe(2)
    expect(list.data.value.map((r) => r.notes.length)).toEqual([1, 0])
    expect(notes.at(-1)).toEqual([1, 0])
    status.value = 'b'
    filter.set('')
    await nextTick()
    // Another subscriber already follows this total, so it is there at once.
    expect([count.loading.value, count.data.value]).toEqual([false, { n: 2 }])
    expect(counts.at(-1)).toBeUndefined()
    status.value = 'c'
    await nextTick()
    expect([count.loading.value, count.data.value]).toEqual([true, { n: 2 }])
    await vi.waitFor(() => expect(count.data.value).toEqual({ n: 0 }))
    status.value = ''
    await nextTick()
    expect([count.loading.value, count.data.value]).toEqual([false, undefined])
    expect(idle).toEqual([{ data: undefined, loading: false }])
  } finally {
    for (const stop of stops) stop()
    scope.stop()
    db.close()
  }
})

test('DevTools shows how each relation is found', async () => {
  const { db, rows } = await store()
  const panel = attachDevtools(db)
  try {
    const plan = panel.explain(rows('a')) as ReturnType<ReturnType<typeof rows>['explain']>
    expect(plan).toMatchObject({
      index: 'status',
      include: { notes: { index: 'task', strategy: 'index', remaining: [] } },
    })
    expect(panel.host.shadowRoot!.textContent).toContain('"index": "task"')
  } finally {
    panel.destroy()
    db.close()
  }
})
