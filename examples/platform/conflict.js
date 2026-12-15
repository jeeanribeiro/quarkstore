import { merge } from '@quarkstore/sync'
import { root } from './model.js'
let base = { title: 'Plan the release', status: 'Open' }
root.innerHTML =
  '<p>Local simulation · No account or server. Change either copy while offline, then reconnect.</p><div class="grid"></div><section><button class="solid">Reconnect</button><div id="resolution"></div><pre aria-live="polite"></pre></section>'
const grid = root.querySelector('.grid'),
  log = root.querySelector('pre'),
  choices = root.querySelector('#resolution')
function device(label) {
  const el = document.createElement('section')
  el.innerHTML =
    '<h2>' +
    label +
    '</h2><input aria-label="' +
    label +
    ' title"><select aria-label="' +
    label +
    ' status"><option>Open</option><option>Done</option></select>'
  grid.append(el)
  const title = el.querySelector('input'),
    status = el.querySelector('select')
  title.value = base.title
  return {
    read: () => ({ title: title.value, status: status.value }),
    write: (v) => {
      title.value = v.title
      status.value = v.status
    },
  }
}
const a = device('Phone'),
  b = device('Laptop')
a.write({ ...base, title: 'Release on Monday' })
b.write({ ...base, title: 'Release on Tuesday' })
function accept(value) {
  base = value
  a.write(value)
  b.write(value)
  log.textContent = 'Both copies agree\n' + JSON.stringify(base, null, 2)
  choices.replaceChildren()
}
root.querySelector('button').onclick = () => {
  const left = a.read(),
    right = b.read(),
    result = merge(base, left, right)
  choices.replaceChildren()
  if (!result.fields.length) return accept(result.value)
  log.textContent = 'Conflict in ' + result.fields.join(', ')
  for (const [label, value] of [
    ['Keep phone', left],
    ['Keep laptop', right],
    ['Combine', { ...result.value, title: left.title + ' / ' + right.title }],
  ]) {
    const button = document.createElement('button')
    button.textContent = label
    button.onclick = () => accept(value)
    choices.append(button)
  }
}
