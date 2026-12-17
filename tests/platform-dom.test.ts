// @vitest-environment jsdom
import { expect, test, vi } from 'vitest'
import { StrictMode, createElement } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { createApp, h, ref } from 'vue'
import { writable } from 'svelte/store'
import { database, table } from '../packages/db/src/index'
import { useQuery, useMutation, useSyncStatus } from '../packages/react/src/index'
import * as vue from '../packages/vue/src/index'
import * as svelte from '../packages/svelte/src/index'
import { attachDevtools } from '../packages/devtools/src/index'
import { mutation } from '../packages/reactive/src/index'
const make = () =>
  database(crypto.randomUUID(), {
    version: 1,
    tables: { rows: table<{ id: number; group: string }>().primaryKey('id').index('group') },
  })
const container = () => document.body.appendChild(document.createElement('main'))
const work = async (x: number) => x
const status = mutation(work)
test('hydrate and unmount a React strict-mode subscription', async () => {
  const db = make(),
    host = container()
  await db.rows.put({ id: 1, group: 'r' })
  const activity: string[] = []
  db.diagnostics.add((e) => activity.push(e.type))
  function App() {
    const rows = useQuery(db.rows.where({ group: 'r' })),
      save = useMutation(work)
    const sync = useSyncStatus(status)
    return createElement(
      'button',
      { onClick: () => save.mutate(9) },
      rows.loading ? 'Waiting' : rows.data.length + ' / ' + (save.data ?? 0) + ' / ' + sync.loading,
    )
  }
  const tree = createElement(StrictMode, {}, createElement(App))
  host.innerHTML = renderToString(tree)
  expect(host.textContent).toBe('Waiting')
  const root = hydrateRoot(host, tree)
  await vi.waitFor(() => expect(host.textContent).toBe('1 / 0 / false'))
  host.querySelector('button')!.click()
  await vi.waitFor(() => expect(host.textContent).toBe('1 / 9 / false'))
  root.unmount()
  expect(activity.filter((x) => x === 'subscribe').length).toBe(
    activity.filter((x) => x === 'unsubscribe').length,
  )
  db.close()
})
test('Vue getter changes and Svelte subscriptions release their stores', async () => {
  const db = make(),
    host = container(),
    group = ref('v')
  await db.rows.put({ id: 1, group: 'v' })
  const app = createApp({
    setup() {
      const rows = vue.useQuery(() => db.rows.where({ group: group.value })),
        save = vue.useMutation(work),
        sync = vue.useSyncStatus(status)
      return () =>
        h(
          'button',
          { onClick: () => save.mutate(4) },
          rows.loading.value
            ? 'Waiting'
            : String(
                rows.error.value ?? save.error.value ?? save.data.value ?? rows.data.value.length,
              ) +
                ' / ' +
                sync.value.loading +
                ' / ' +
                save.loading.value,
        )
    },
  })
  app.mount(host)
  await vi.waitFor(() => expect(host.textContent).toBe('1 / false / false'))
  group.value = 's'
  await vi.waitFor(() => expect(host.textContent).toBe('0 / false / false'))
  host.querySelector('button')!.click()
  await vi.waitFor(() => expect(host.textContent).toBe('4 / false / false'))
  app.unmount()
  const q = writable(db.rows.where({ group: 'v' })),
    seen: number[] = []
  const stop = svelte.createQuery(q).subscribe((s) => {
    if (!s.loading) seen.push(s.data.length)
  })
  const m = svelte.createMutation(work),
    off = m.subscribe(() => {})
  await m.mutate(7)
  await vi.waitFor(() => expect(seen).toEqual([1]))
  q.set(db.rows.where({ group: 's' }))
  await vi.waitFor(() => expect(seen).toEqual([1, 0]))
  off()
  stop()
  db.close()
})
test('inspector paginates, hides data and records events', async () => {
  const db = make()
  await db.rows.bulkPut(Array.from({ length: 12 }, (_, id) => ({ id, group: 'private' })))
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { estimate: async () => ({ usage: 1, quota: 2 }) },
  })
  const inspector = attachDevtools(db, { container: container(), capacity: 3, slow: 0 })
  const root = inspector.host.shadowRoot!
  const click = (text: string) =>
    [...root.querySelectorAll('button')].find((b) => b.textContent === text)!.click()
  await vi.waitFor(() => expect(root.textContent).toContain('Content hidden'))
  expect(root.textContent).not.toContain('private')
  click('Next')
  await vi.waitFor(() => expect(root.textContent).toContain('Page 2'))
  click('Previous')
  click('Reveal records')
  await vi.waitFor(() => expect(root.textContent).toContain('private'))
  root.querySelector('select')!.dispatchEvent(new Event('change'))
  await vi.waitFor(() => expect(root.textContent).not.toContain('private'))
  inspector.explain(db.rows.where({ group: 'x' }))
  await db.rows.get(9)
  await expect(db.rows.add({ id: 1, group: 'x' })).rejects.toThrow()
  await vi.waitFor(() => expect(inspector.report().errors).toBe(1))
  expect(inspector.report().events).toHaveLength(3)
  expect(JSON.stringify(inspector.report())).not.toContain('private')
  root.querySelector('section')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  expect(db.diagnostics.size).toBe(0)
  db.close()
})

test('inspector explains omissions and the shorter index without changing the plan', () => {
  const db = database(crypto.randomUUID(), {
    version: 1,
    tables: {
      rows: table<{ id: number; group: string; score?: number }>()
        .primaryKey('id')
        .index(['group', 'score']),
    },
  })
  const inspector = attachDevtools(db)
  const root = inspector.host.shadowRoot!
  try {
    const q = db.rows.where({ group: 'x' })
    expect(inspector.explain(q)).toEqual(q.explain())
    expect(root.textContent).toContain(
      'The group+score index leaves out rows without valid keys for score. Use the group index to find them.',
    )
    inspector.explain(db.rows.orderBy('group'))
    expect(root.textContent).toContain('Use the primary key index to find them.')
    inspector.explain(db.rows)
    expect(root.textContent).not.toContain('leaves out')
  } finally {
    inspector.destroy()
    db.close()
  }
})

test('floating inspector hides records again, handles read errors and releases downloads', async () => {
  const db = make()
  await db.rows.put({ id: 1, group: 'hidden', ...{ stamp: 9007199254740993n } })
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { estimate: async () => ({}) },
  })
  const panel = attachDevtools(db)
  const root = panel.host.shadowRoot!
  const click = (text: string) =>
    [...root.querySelectorAll('button')].find((b) => b.textContent === text)!.click()
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  const revoke = vi.fn()
  try {
    await vi.waitFor(() => expect(root.textContent).toContain('Content hidden'))
    click('Reveal records')
    await vi.waitFor(() => expect(root.textContent).toContain('9007199254740993'))
    click('Hide records')
    await vi.waitFor(() => expect(root.textContent).not.toContain('9007199254740993'))
    root.querySelector('section')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }))
    expect(panel.host.isConnected).toBe(true)
    vi.spyOn(db.rows, 'limit').mockImplementationOnce(() => {
      throw Error('Storage unavailable')
    })
    click('Refresh')
    await vi.waitFor(() => expect(root.textContent).toContain('Storage unavailable'))
    vi.useFakeTimers()
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = () => 'blob:diagnostics'
        static revokeObjectURL = revoke
      },
    )
    click('Export diagnostics')
    expect(download).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(1000)
    expect(revoke).toHaveBeenCalledWith('blob:diagnostics')
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    download.mockRestore()
    click('Close')
    db.close()
  }
  expect(panel.host.isConnected).toBe(false)
})
