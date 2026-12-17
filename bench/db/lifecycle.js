import { run } from './open-trial.js'

// Same descriptors as the one-table benchmark, including both index paths.
// Creating a readonly transaction exposes descriptors synchronously. Only its
// creation and descriptor reads belong inside the checked reopen measurement.
function validate(handle) {
  const store = handle.transaction('items').objectStore('items')
  const status = store.index('status')
  const compound = store.index('status+n')
  const path = compound.keyPath
  if (
    handle.objectStoreNames.length !== 2 ||
    !handle.objectStoreNames.contains('$quark') ||
    store.keyPath !== 'id' ||
    store.autoIncrement ||
    store.indexNames.length !== 2 ||
    status.keyPath !== 'status' ||
    status.unique ||
    status.multiEntry ||
    !Array.isArray(path) ||
    path.length !== 2 ||
    path[0] !== 'status' ||
    path[1] !== 'n' ||
    compound.unique ||
    compound.multiEntry
  )
    throw Error('Invalid reopen descriptors')
  return store.transaction
}

// New databases on one already active origin. Keep these results separate
// from the 36 real navigations. Balance position and predecessor in each block.
export async function compareLifecycle(previous) {
  const labels = ['quark', 'previous', 'native', 'tracked']
  const order = [
    [0, 1, 3, 2],
    [1, 2, 0, 3],
    [2, 3, 1, 0],
    [3, 0, 2, 1],
  ]
  const samples = Object.fromEntries(labels.map((k) => [k, []]))
  for (let pass = 0; pass < 44; pass++) {
    for (const index of order[pass % 4]) {
      const label = labels[index]
      const m = await run(label, previous, index >= 2 ? validate : undefined)
      if (pass >= 4)
        samples[label].push([
          +(m.setup + m.open).toFixed(2),
          m.dispatch,
          m.reopen,
          m.checked ?? m.reopen,
        ])
    }
  }
  return samples
}
