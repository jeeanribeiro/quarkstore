import { createHash } from 'node:crypto'
export const revision = '3eeb6026bc7f25884491fbadc1941aaffe0ed104'
const digest = (data) => createHash('sha256').update(data).digest('hex')
async function source(path, expected) {
  const r = await fetch(
    'https://raw.githubusercontent.com/excalidraw/excalidraw/' + revision + '/excalidraw-app/' + path,
    { signal: AbortSignal.timeout(30000) },
  )
  const code = await r.text()
  if (!r.ok || digest(code) !== expected) throw Error('Unverified Excalidraw source ' + path)
  return code
}
const [data, constants, tabSync] = await Promise.all([
  source('data/LocalData.ts', 'fbcdffc593fcf34de128d3f4d69bdfb37ce0ba2ec5f33cc25f68e64a18ea8933'),
  source('app_constants.ts', 'f231748399fc196f0e1512c46e4b9c233d6516bfcdc215aaa00b7696ef3180e5'),
  source('data/tabSync.ts', '8130dc293e17a3b002a88f377e13d9d5802afe5f3244b0e46b5e2aa252fc8928'),
])
function between(start, end) {
  const a = data.indexOf(start),
    b = data.indexOf(end, a)
  if (a < 0 || b < 0) throw Error('Missing Excalidraw method')
  return data.slice(a, b)
}
// Compile the original adapter and file callbacks without importing canvas/UI code.
// Only the storage constants, synchronization helper and a read barrier are needed.
const parts = Object.fromEntries(
  ['IDB_LIBRARY', 'VERSION_FILES', 'VERSION_DATA_STATE'].map((k) => [
    k,
    constants.match(new RegExp(k + ': "([^"]+)"'))[1],
  ]),
)
export const drawing = [
  'import { get, set, getMany, setMany, createStore } from "idb-keyval"',
  'const STORAGE_KEYS=' + JSON.stringify(parts),
  tabSync.replace('import { STORAGE_KEYS } from "../app_constants";', ''),
  data.match(/const filesStore = createStore\([^;]+;/)[0],
  'export const files={' + between('getFiles(ids) {', '\n  });') + '}',
  between('export class LibraryIndexedDBAdapter', '/** LS Adapter'),
  'export const barrier=()=>get("file-0",filesStore)',
].join('\n')
