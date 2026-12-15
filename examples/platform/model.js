import { database, table } from '@quarkstore/db'
export const tasks = table().primaryKey('id').index('status').index(['status', 'updated'])
export const workspace = (name) => database('quark-demo-' + name, { version: 1, tables: { tasks } })
export const task = (title, status = 'Open') => ({
  id: Array.from(crypto.getRandomValues(new Uint32Array(3))).join('-'),
  title,
  status,
  updated: Date.now(),
})
export const seed = async (db) => {
  if (!(await db.tasks.count()))
    await db.tasks.bulkPut(
      [
        'Sketch the board',
        'Choose an index',
        'Test offline',
        'Check the query plan',
        'Review the build',
        'Ship the preview',
        'Create a backup',
        'Read the docs',
        'Explore the inspector',
      ].map((title, i) => task(title, i < 5 ? 'Open' : i < 8 ? 'Doing' : 'Done')),
    )
}
export const root = document.querySelector('#app')
export const showError = (e) => {
  document.querySelector('#error').textContent = String(e)
}
window.addEventListener('unhandledrejection', (e) => showError(e.reason))
