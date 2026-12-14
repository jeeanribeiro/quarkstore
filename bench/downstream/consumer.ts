// Resolve "localforage" to the candidate in both the bundler and TypeScript.
// This file is copied to the disposable consumer with the pinned application types.
import { Settings } from '@jupyterlite/services/lib/settings/settings.js'
import type { ILocalForage } from '@jupyterlite/localforage/lib/tokens.js'
import storage, { type CompatOptions, type LocalForage as Instance } from 'localforage'
import * as keyval from 'idb-keyval'

// Only for a migration in which the legacy ambient declarations have been removed.
declare global {
  type LocalForage = Instance
  type LocalForageOptions = CompatOptions
}

const token: ILocalForage = { localforage: storage }
const settings = new Settings({ ...token, storageDrivers: [storage.INDEXEDDB] })
const names: Promise<string[]> = settings.list().then((rows) => rows.ids)
const files = keyval.createStore('files', 'files')
const loaded: Promise<({ id: string } | undefined)[]> = keyval.getMany(['a', 'b'], files)
export { names, loaded }
