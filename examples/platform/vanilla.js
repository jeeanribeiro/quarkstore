import { workspace, task, seed, root } from './model.js'
const db = workspace('plain')
// Open storage in parallel with building the controls. The first query waits for seeding.
const ready = seed(db)
root.inert = true
root.innerHTML =
  '<section><form><input required placeholder="New task"><button class="solid">Add task</button></form><label>Filter <select><option>Open</option><option>Doing</option><option>Done</option></select></label><button id="inspect">Open inspector</button><div id="list"></div><h2>Query plan</h2><pre></pre></section>'
const filter = root.querySelector('select'),
  list = root.querySelector('#list')
let inspector
const query = () => db.tasks.where({ status: filter.value }).orderBy('updated', 'desc').limit(10)
async function render() {
  const q = query()
  const rows = await q.toArray()
  list.replaceChildren()
  for (const row of rows) {
    const item = document.createElement('article'),
      btn = document.createElement('button')
    item.textContent = row.title + ' '
    btn.textContent = 'Remove'
    btn.onclick = async () => {
      await db.tasks.delete(row.id)
      await render()
    }
    item.append(btn)
    list.append(item)
  }
  root.querySelector('pre').textContent = JSON.stringify(q.explain(), null, 2)
  inspector?.explain(q)
}
root.querySelector('form').onsubmit = async (e) => {
  e.preventDefault()
  const input = root.querySelector('input')
  await db.tasks.put(task(input.value, filter.value))
  input.value = ''
  await render()
}
root.querySelector('#inspect').onclick = async () => {
  inspector?.destroy()
  const { attachDevtools } = await import('@quarkstore/devtools')
  inspector = attachDevtools(db)
  inspector.explain(query())
}
filter.onchange = render
await ready
await render()
root.inert = false
