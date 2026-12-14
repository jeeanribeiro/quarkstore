// Runs in an empty browser context. Application code is bundled separately for each provider.
export async function measure({ rounds, warmups, plugins, files, fileBytes, libraryItems }) {
  const providers = [window.Reference, window.Candidate]
  const settings = providers.map(
    (api) =>
      new api.Settings({
        localforage: api.storage,
        storageName: 'JupyterLite Storage',
        storageDrivers: [api.storage.INDEXEDDB],
      }),
  )
  const ids = Array.from({ length: plugins }, (_, i) => '@test/plugin-' + i)
  const raw = ids.map((_, i) => JSON.stringify({ i, padding: 'x'.repeat(512) }))
  const fileIds = Array.from({ length: files }, (_, i) => 'file-' + i)
  const addedFiles = new Map(
    fileIds.map((id, i) => [
      id,
      {
        id,
        created: i + 1,
        mimeType: 'image/png',
        dataURL: 'data:image/png;base64,' + 'A'.repeat(fileBytes),
      },
    ]),
  )
  const library = {
    type: 'excalidrawlib',
    version: 2,
    libraryItems: Array.from({ length: libraryItems }, (_, i) => ({
      id: 'item-' + i,
      elements: [{ type: 'rectangle', x: i, y: 5, width: 30, height: 30 }],
    })),
  }
  function check(ok, label) {
    if (!ok) throw new Error('Verification failed for ' + label)
  }
  function verifyList(list) {
    check(
      list.ids.length === plugins &&
        list.values.every((v, i) => v.id === ids[i] && v.raw === raw[i] && v.settings.i === i),
      'JupyterLite settings',
    )
  }
  function verifyFiles(result) {
    check(
      result.loadedFiles.length === files &&
        !result.erroredFiles.size &&
        result.loadedFiles.every(
          (row, i) =>
            row.id === fileIds[i] &&
            row.created === addedFiles.get(row.id).created &&
            row.dataURL === addedFiles.get(row.id).dataURL &&
            row.lastRetrieved > 0,
        ),
      'Excalidraw files',
    )
  }
  // Run the actual memory driver used by JupyterLite outside the timed path.
  for (const api of providers) {
    await api.storage.defineDriver(window.Memory.default)
    const memory = api.storage.createInstance({
      name: 'memory-check',
      driver: window.Memory.default._driver,
    })
    await memory.setItem('x', { ok: true })
    check((await memory.getItem('x')).ok, 'external driver')
  }
  let revision = 0
  const cases = {
    settingsSave: async (i) => {
      raw[0] = JSON.stringify({ i: 0, revision: ++revision, padding: 'x'.repeat(512) })
      return Promise.all(ids.map((id, k) => settings[i].save(id, raw[k])))
    },
    settingsList: async (i) => {
      const lists = []
      for (let j = 0; j < 3; j++) lists.push(await settings[i].list())
      return lists
    },
    filesSave: async (i) => {
      addedFiles.get(fileIds[0]).created = ++revision
      return providers[i].files.saveFiles({ addedFiles })
    },
    filesLoad: async (i) => {
      const results = []
      for (let j = 0; j < 3; j++) {
        results.push(await providers[i].files.getFiles(fileIds))
        // The application enqueues lastRetrieved writes without awaiting them.
        // A read in a subsequent transaction is a barrier for those writes.
        const committed = await providers[i].barrier()
        check(committed.lastRetrieved === results[j].loadedFiles[0].lastRetrieved, 'retrieval metadata')
      }
      return results
    },
    libraryRoundTrip: async (i) => {
      library.libraryItems[0].revision = ++revision
      const adapter = providers[i].LibraryIndexedDBAdapter
      const results = []
      for (let j = 0; j < 10; j++) {
        await adapter.save(library)
        results.push(await adapter.load())
      }
      return results
    },
  }
  for (let i = 0; i < 2; i++) {
    library.libraryItems[0].revision = ++revision
    await cases.settingsSave(i)
    verifyList(await settings[1 - i].list())
    check(!(await cases.filesSave(i)).erroredFiles.size, 'file writes')
    verifyFiles(await providers[1 - i].files.getFiles(fileIds))
    await providers[1 - i].barrier()
    await providers[i].LibraryIndexedDBAdapter.save(library)
    check(
      JSON.stringify(await providers[1 - i].LibraryIndexedDBAdapter.load()) === JSON.stringify(library),
      'library rollback',
    )
  }
  const timings = {}
  for (const [name, run] of Object.entries(cases)) {
    const samples = []
    const transactions = []
    for (let i = 0; i < 2; i++) {
      let count = 0
      const original = IDBDatabase.prototype.transaction
      IDBDatabase.prototype.transaction = function (...args) {
        count++
        return original.apply(this, args)
      }
      try {
        await run(i)
      } finally {
        IDBDatabase.prototype.transaction = original
      }
      transactions.push(count)
    }
    for (let n = -warmups; n < rounds; n++) {
      const pair = []
      for (const i of n % 2 ? [1, 0] : [0, 1]) {
        const start = performance.now()
        const result = await run(i)
        pair[i] = performance.now() - start
        if (name === 'settingsList') result.forEach(verifyList)
        if (name === 'settingsSave') verifyList(await settings[1 - i].list())
        if (name === 'filesSave') {
          check(!result.erroredFiles.size && result.savedFiles.size === files, 'saveFiles')
          verifyFiles(await providers[1 - i].files.getFiles(fileIds))
          await providers[1 - i].barrier()
        }
        if (name === 'filesLoad') result.forEach(verifyFiles)
        if (name === 'libraryRoundTrip')
          check(
            result.every((v) => JSON.stringify(v) === JSON.stringify(library)),
            'library',
          )
      }
      if (n >= 0) samples.push(pair)
    }
    timings[name] = { samples, transactions }
    console.log('Completed ' + name)
  }
  return timings
}
