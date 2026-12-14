import { idb, release } from './idb.js'
import { local } from './local.js'
import { serializer } from './serializer.js'

export const INDEXEDDB = idb._driver,
  LOCALSTORAGE = local._driver
export const WEBSQL = 'webSQLStorage'
export interface CompatOptions {
  name?: string
  storeName?: string
  driver?: string | string[]
  version?: number
  description?: string
  size?: number
  existingOnly?: boolean
  batching?: 'independent' | 'atomic'
  onBlocked?: (name: string) => void
}
export type Settings = CompatOptions & { name: string; storeName: string; version: number }
export interface Serializer {
  serialize(value: unknown, done: (text: string | null, error?: unknown) => void): void
  deserialize(text: string): any
  bufferToString(data: ArrayBuffer): string
  stringToBuffer(text: string): ArrayBuffer
}
type Call = (this: LocalForage, ...args: any[]) => Promise<any>
export interface Driver {
  _driver: string
  _support?: boolean | (() => boolean | Promise<boolean>)
  _initStorage(this: LocalForage, options: Settings): Promise<void>
  getItem: Call
  setItem: Call
  removeItem: Call
  length: Call
  clear: Call
  keys: Call
  key: Call
  iterate: Call
  dropInstance?: Call
}

type Callback<T> = (error: any, value: T) => void
type Simple = (error?: any) => void
type Failure = (e: any) => void
const drivers = new Map<string, Driver>([
  [INDEXEDDB, idb],
  [LOCALSTORAGE, local],
])
const support = new Map<string, boolean>()
const unavailable = () => new Error('No available storage method found.')
const methods = [
  '_initStorage',
  'getItem',
  'setItem',
  'removeItem',
  'length',
  'clear',
  'keys',
  'key',
  'iterate',
] as const

function callbacks<T>(p: Promise<T>, ok?: (result: T) => void, fail?: Failure) {
  if (ok || fail) p.then(ok, fail)
  return p
}
function check(options: CompatOptions) {
  if (options.version !== undefined && typeof options.version !== 'number')
    throw new Error('Database version must be a number.')
  if (options.version !== undefined && (!Number.isSafeInteger(options.version) || options.version < 1))
    throw new Error('Database version must be a positive integer.')
  if (options.name?.startsWith('quarkstore-cache:')) throw new TypeError('Reserved cache database')
}
function available(name: string) {
  try {
    if (name === INDEXEDDB) return !!globalThis.indexedDB
    if (name === LOCALSTORAGE) return !!globalThis.localStorage
    return support.get(name) === true
  } catch {
    return false
  }
}

export class LocalForage {
  readonly INDEXEDDB = INDEXEDDB
  readonly LOCALSTORAGE = LOCALSTORAGE
  readonly WEBSQL = WEBSQL
  readonly createInstance = createInstance
  readonly supports = available
  _dbInfo: any
  private settings: Settings
  private order: string[] = []
  private selected: Driver | null = null
  _ready: Promise<void> | null = null
  private active = 0
  private closing = false
  private generation = 0
  constructor(options: CompatOptions = {}) {
    check(options)
    this.settings = {
      name: 'localforage',
      storeName: 'keyvaluepairs',
      version: 1,
      description: '',
      size: 4980736,
      ...options,
    }
    this.select(options.driver ?? [INDEXEDDB, WEBSQL, LOCALSTORAGE])
  }
  private select(input: string | string[]) {
    const list = Array.isArray(input) ? input : [input]
    this.order = list.filter((d) => available(d) && (!this.settings.existingOnly || d === INDEXEDDB))
    this.selected = drivers.get(this.order[0]) ?? null
    this.settings.driver = this.selected?._driver
  }
  driver() {
    return this.selected?._driver ?? null
  }
  config(): Settings
  config<K extends keyof Settings>(key: K): Settings[K]
  config(options: CompatOptions): true | Error | Promise<void>
  config(value?: CompatOptions | keyof Settings) {
    // localForage returns the live config. Callers can retain this object across driver changes.
    if (value === undefined) return this.settings
    if (typeof value === 'string') return this.settings[value]
    if (this._ready) return new Error("Can't call config() after localforage has been used.")
    try {
      check(value)
    } catch (e) {
      return e as Error
    }
    const previous = this.driver()
    Object.assign(this.settings, value)
    this.settings.driver = previous ?? undefined
    if (value.storeName) this.settings.storeName = value.storeName.replace(/\W/g, '_')
    if (value.driver) return this.setDriver(value.driver)
    if (value.existingOnly) this.select(INDEXEDDB)
    return true as const
  }
  getSerializer(ok?: (s: Serializer) => void): Promise<Serializer> {
    return callbacks(Promise.resolve(serializer), ok)
  }
  getDriver(name: string, ok?: (d: Driver) => void, fail?: Failure) {
    const d = drivers.get(name)
    return callbacks(
      d ? Promise.resolve(d) : Promise.reject<Driver>(new Error('Driver not found.')),
      ok,
      fail,
    )
  }
  defineDriver(d: Driver, ok?: () => void, fail?: Failure) {
    const task = async () => {
      if (
        !d?._driver ||
        d._driver === INDEXEDDB ||
        d._driver === LOCALSTORAGE ||
        methods.some((k) => typeof d[k] !== 'function') ||
        (d.dropInstance !== undefined && typeof d.dropInstance !== 'function')
      )
        throw new Error(
          'Custom driver not compliant; see https://mozilla.github.io/localForage/#definedriver',
        )
      const canUse = typeof d._support === 'function' ? await d._support() : (d._support ?? true)
      drivers.set(d._driver, d)
      support.set(d._driver, !!canUse)
    }
    return callbacks(task(), ok, fail)
  }
  setDriver(input: string | string[], ok?: () => void, fail?: Failure) {
    const next = async () => {
      if (this.active) throw new Error('Await pending operations before switching drivers')
      const previous = this.selected
      this.close()
      this.select(input)
      if (!this.selected) {
        this.selected = previous
        this.settings.driver = previous?._driver
        throw unavailable()
      }
    }
    const task = next()
    task.catch(() => {}) // config() can defer error handling to ready().
    return callbacks(task, ok, fail)
  }
  _initStorage(options: Settings) {
    return this.selected!._initStorage.call(this, options)
  }
  private async init() {
    const generation = this.generation
    check(this.settings)
    for (const name of this.order) {
      this.selected = drivers.get(name)!
      this.settings.driver = name
      try {
        await this._initStorage({ ...this.settings })
        return
      } catch (error) {
        if (generation !== this.generation) throw error
        this.release()
        if (this.settings.existingOnly) throw error
      }
    }
    if (this.order.length) this.selected = null
    throw unavailable()
  }
  ready(callback?: Simple) {
    return callbacks((this._ready ??= this.init()), callback, callback)
  }
  private release() {
    if (this.selected === idb) release(this._dbInfo)
    this._dbInfo = undefined
  }
  close() {
    if (this.active) {
      this.closing = true
      return
    }
    this.generation++
    this.release()
    this._ready = null
    this.closing = false
  }
  private call<T>(name: keyof Driver, args: any[], cb?: Function): Promise<T> {
    this.active++
    const p = this.ready().then(() => {
      const run = this.selected?.[name] as Call | undefined
      if (!run) throw new Error('Method ' + name + ' is not implemented by the current driver')
      return run.apply(this, args)
    })
    const finish = () => {
      if (--this.active === 0 && this.closing) this.close()
    }
    p.then(finish, finish)
    if (cb)
      p.then(
        (v) => cb(null, v),
        (e) => cb(e),
      )
    return p
  }
  getItem<T = unknown>(key: string, cb?: Callback<T | null>) {
    return this.call<T | null>('getItem', [key], cb)
  }
  setItem<T>(key: string, value: T, cb?: Callback<T>) {
    return this.call<T>('setItem', [key, value], cb)
  }
  removeItem(key: string, cb?: Simple) {
    return this.call<void>('removeItem', [key], cb)
  }
  clear(cb?: Simple) {
    return this.call<void>('clear', [], cb)
  }
  keys(cb?: Callback<string[]>) {
    return this.call<string[]>('keys', [], cb)
  }
  key(i: number, cb?: Callback<string | null>) {
    return this.call<string | null>('key', [i], cb)
  }
  length(cb?: Callback<number>) {
    return this.call<number>('length', [], cb)
  }
  iterate<T = unknown, R = unknown>(
    fn: (value: T, key: string, index: number) => R | undefined,
    cb?: Callback<R | undefined>,
  ) {
    return this.call<R | undefined>('iterate', [fn], cb)
  }
  dropInstance(o?: CompatOptions | Simple, cb?: Simple) {
    const opts = typeof o === 'object' && o !== null ? o : {}
    check(opts)
    return this.call<void>('dropInstance', [opts], typeof o === 'function' ? o : cb)
  }
}

export function createInstance(options?: CompatOptions) {
  return new LocalForage(options)
}
export default createInstance()
