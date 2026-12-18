// @vitest-environment jsdom
import { expect, test, vi } from 'vitest'
import { StrictMode, createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { hydrateRoot } from 'react-dom/client'
import { ref, effectScope, nextTick } from 'vue'
import { derived, writable } from 'svelte/store'
import { database, table } from '../packages/db/src/index'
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
