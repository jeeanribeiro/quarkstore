import { workspace, seed, root } from './model.js'
import { discover, importStore } from '@quarkstore/db/migrate'
const source = workspace('source')
await seed(source)
const [origin] = await discover(source.name)
root.innerHTML =
  '<section><h2>1 / Discover</h2><p id="source"></p><h2>2 / Map a field</h2><label>Title prefix <input value="Imported · "></label><button id="preview">Dry run</button><h2>3 / Copy and verify</h2><button id="start" disabled>Import</button><button id="stop" disabled>Cancel</button><pre aria-live="polite"></pre></section>'
root.querySelector('#source').textContent =
  origin.database +
  ' / ' +
  origin.store +
  ' · ' +
  (await source.tasks.count()) +
  ' rows. Only demo data is used.'
const input = root.querySelector('input'),
  preview = root.querySelector('#preview'),
  start = root.querySelector('#start'),
  stop = root.querySelector('#stop'),
  log = root.querySelector('pre')
let controller, dest
async function run(dryRun) {
  controller = new AbortController()
  if (!dest) dest = workspace('staging-' + Date.now())
  stop.disabled = false
  preview.disabled = start.disabled = input.disabled = true
  const prefix = input.value
  try {
    const result = await importStore(origin, dest.tasks, {
      map: (r) => ({ ...r, title: prefix + r.title }),
      dryRun,
      resume: true,
      chunkSize: 1,
      signal: controller.signal,
      onProgress: (r) => (log.textContent = r.count + ' records processed'),
    })
    log.textContent =
      (dryRun ? 'Preview · ' : 'Verified · ') +
      result.count +
      ' rows\n' +
      (dryRun ? prefix + (await source.tasks.first()).title : (await dest.tasks.first()).title)
    if (dryRun) start.disabled = false
    else {
      dest.close()
      indexedDB.deleteDatabase(dest.name)
      dest = null
      preview.disabled = input.disabled = false
    }
  } catch (e) {
    log.textContent = String(e)
    start.disabled = false
    start.textContent = 'Resume'
  } finally {
    stop.disabled = true
  }
}
preview.onclick = () => run(true)
start.onclick = () => run(false)
stop.onclick = () => controller.abort()
