import { run } from './open-trial.js'

const { engine, step, total, id } = document.body.dataset
const title = document.querySelector('h1')
const detail = document.querySelector('pre')
let hidden = document.hidden
document.addEventListener('visibilitychange', () => {
  hidden ||= document.hidden
})
try {
  if (window !== window.top) throw Error('Open this test in a browser tab')
  // The benchmark must be the first IndexedDB operation on this page.
  const result = await run(engine)
  const response = await fetch('sample', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, step: Number(step), result, hidden, ua: navigator.userAgent }),
  })
  if (!response.ok) throw Error('The local server could not save this sample.')
  const data = await response.json()
  if (data.next) {
    const next = new URL(data.next)
    if (next.protocol !== location.protocol || next.hostname !== location.hostname)
      throw Error('Invalid test host')
    location.replace(next)
  } else {
    title.textContent = 'Report received'
    detail.textContent =
      total +
      ' first opens · mean latency\nIndexedDB   ' +
      data.native.toFixed(2) +
      (data.tracked == null ? '' : ' ms\nTracked IDB ' + data.tracked.toFixed(2)) +
      ' ms\nQuarkStore  ' +
      data.quark.toFixed(2) +
      ' ms' +
      (data.hidden ? '\nA page was hidden during measurement.' : '\nAll pages stayed visible.')
  }
} catch (e) {
  title.textContent = 'Test interrupted'
  detail.textContent = String(e)
}
