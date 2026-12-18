import type { Database, Cursor } from '@quarkstore/db'
type Entry = { type: string; detail: string; ms?: number; time: number }
export function attachDevtools(
  db: Database,
  options: { container?: HTMLElement; slow?: number; capacity?: number } = {},
) {
  const host = document.createElement('aside'),
    root = host.attachShadow({ mode: 'open' })
  host.setAttribute('aria-label', 'QuarkStore inspector')
  const element = <T extends keyof HTMLElementTagNameMap>(
    tag: T,
    text = '',
    parent: HTMLElement | ShadowRoot = root,
  ) => {
    const el = document.createElement(tag)
    el.textContent = text
    parent.append(el)
    return el
  }
  element(
    'style',
    `
 :host{color-scheme:light dark;display:block;font:14px/1.5 system-ui;z-index:2147483640;color:CanvasText}
 section{background:Canvas;box-shadow:0 6px 36px #0004;border:1px solid GrayText;border-radius:14px;padding:16px;max-width:100%;max-height:80vh;overflow:auto}
 h2{font-size:16px;margin:0 0 8px} button,select{font:inherit;color:inherit;background:transparent;border:1px solid GrayText;padding:5px 9px;margin:3px;border-radius:6px}
 button:enabled{cursor:pointer}button:disabled{opacity:.45}button:focus-visible,select:focus-visible{outline:3px solid Highlight}
 pre{font:12px/1.6 monospace;white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0;padding:6px;background:color-mix(in srgb,CanvasText 6%,Canvas)}
 `,
  )
  if (!options.container)
    host.style.cssText = 'position:fixed;bottom:14px;right:14px;width:min(430px,94vw)'
  const panel = element('section')
  element('h2', 'QuarkStore / ' + db.name, panel)
  const select = element('select', '', panel)
  select.setAttribute('aria-label', 'Table')
  for (const name of Object.keys(db.options.tables)) element('option', name, select)
  function button(text: string, action: () => void) {
    const el = element('button', text, panel)
    el.type = 'button'
    el.onclick = () => {
      el.focus()
      action()
    }
    return el
  }
  const events: Entry[] = [],
    capacity = options.capacity ?? 200
  const history: (Cursor | undefined)[] = [undefined]
  let next: Cursor | undefined,
    show = false,
    generation = 0,
    usage: StorageEstimate = {}
  const prev = button('Previous', () => {
    history.pop()
    void load()
  })
  const more = button('Next', () => {
    history.push(next)
    void load()
  })
  const reveal = button('Reveal records', () => {
    show = !show
    reveal.textContent = show ? 'Hide records' : 'Reveal records'
    void load()
  })
  button('Refresh', () => void load())
  const rows = element('pre', '', panel),
    plan = element('pre', 'Select a query with inspector.explain(query).', panel)
  const summary = element('pre', '', panel),
    timeline = element('pre', '', panel)
  const report = () => {
    const times = events.flatMap((e) => (e.ms === undefined ? [] : [e.ms])).sort((a, b) => a - b)
    const p = (n: number) => Number((times[Math.ceil(times.length * n) - 1] ?? 0).toFixed(2))
    return {
      usage: { usage: usage.usage, quota: usage.quota },
      p50: p(0.5),
      p95: p(0.95),
      slow: times.filter((t) => t >= (options.slow ?? 16)).length,
      errors: events.filter((e) => e.type === 'abort' || e.type === 'error').length,
      events: events.slice(),
    }
  }
  const record = (entry: Omit<Entry, 'time'>) => {
    events.push({ ...entry, time: Date.now() })
    if (events.length > capacity) events.shift()
    const { p50, p95, errors, slow } = report()
    summary.textContent =
      'p50 ' +
      p50 +
      ' ms · p95 ' +
      p95 +
      ' ms · ' +
      errors +
      ' errors · ' +
      slow +
      ' slow\nStorage ' +
      (usage.usage ?? 'unknown') +
      ' / ' +
      (usage.quota ?? 'unknown') +
      ' bytes'
    timeline.textContent = events
      .slice(-10)
      .reverse()
      .map((e) => e.type + '  ' + e.detail + (e.ms !== undefined ? '  ' + e.ms.toFixed(2) + ' ms' : ''))
      .join('\n')
  }
  db.diagnostics.add(record)
  const json = (x: unknown) =>
    JSON.stringify(x, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2)
  async function load() {
    const step = ++generation,
      name = select.value
    try {
      const store = (db as any)[name],
        page = await store.limit(10).page(history.at(-1))
      if (step !== generation) return
      next = page.cursor
      more.disabled = !next
      prev.disabled = history.length < 2
      rows.textContent =
        json(store.definition) +
        '\nPage ' +
        history.length +
        ' · ' +
        page.rows.length +
        ' records\n' +
        (show ? json(page.rows) : 'Content hidden')
    } catch (e) {
      if (step === generation) rows.textContent = String(e)
    }
  }
  const destroy = () => {
    generation++
    db.diagnostics.delete(record)
    host.remove()
  }
  button('Export diagnostics', () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([json(report())], { type: 'application/json' }))
    a.download = 'quarkstore-diagnostics.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  })
  button('Close', destroy)
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') destroy()
  })
  select.onchange = () => {
    history.splice(1)
    show = false
    reveal.textContent = 'Reveal records'
    void load()
  }
  ;(options.container ?? document.body).append(host)
  void navigator.storage
    ?.estimate?.()
    .then((result) => {
      usage = result
      record({ type: 'storage', detail: 'estimate' })
    })
    .catch(() => {})
  void load()
  return {
    host,
    destroy,
    report,
    explain(query: { explain(): unknown }) {
      const value = query.explain()
      plan.textContent = json(value)
      const p = value as {
        fields: string[]
        requires?: string[]
        index: string
        interval?: { field?: string; values?: unknown[] }
        merge?: boolean
      }
      if (p?.interval?.values) {
        plan.textContent += p.interval.values.length
          ? '\nRead one interval per distinct ' + p.interval.field + ' value in one transaction.'
          : '\nThe empty value list matches no rows.'
        if (p.merge && p.interval.values.length)
          plan.textContent += ' Merge ordered results and return each row once.'
      }
      if (p?.requires?.length) {
        const exact = p.fields.slice(0, -p.requires.length).join('+')
        plan.textContent +=
          '\nThe ' +
          p.index +
          ' index leaves out rows without valid keys for ' +
          p.requires.join(', ') +
          '. Use the ' +
          (exact || 'primary key') +
          ' index to find them.'
      }
      return value
    },
  }
}
