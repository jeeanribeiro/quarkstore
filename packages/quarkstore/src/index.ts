import { engine, type Options } from './engine.js'
import { make, type Store, type Schema } from './store.js'
export type { Options } from './engine.js'
export type { Store, Key, Pair, Schema, Change } from './store.js'

export function createStore<S extends object = Schema>(options: Options = {}): Store<S> {
  return make<S>(engine(options))
}
