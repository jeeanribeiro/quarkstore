import { deserialize, serialize, serializer } from './serializer.js'
import type { CompatOptions, Driver } from './index.js'

export const LOCALSTORAGE = 'localStorageWrapper'
function prefix(name: string, store?: string) {
  return name + '/' + (store && store !== 'keyvaluepairs' ? store + '/' : '')
}

function keys(base: string) {
  const names: string[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const name = localStorage.key(i)
    if (name?.startsWith(base)) names.push(name.slice(base.length))
  }
  return names
}
function clear(base: string) {
  for (const key of keys(base)) localStorage.removeItem(base + key)
}
function read(base: string, key: string) {
  const value = localStorage.getItem(base + key)
  return value === null ? null : deserialize(value)
}

export const local: Driver = {
  _driver: LOCALSTORAGE,
  async _initStorage(options) {
    const base = prefix(options.name, options.storeName)
    const check = base + '__probe__' + Math.random()
    if (!localStorage.length) {
      localStorage.setItem(check, check)
      localStorage.removeItem(check)
    }
    this._dbInfo = { ...options, serializer, base }
  },
  async getItem(key: string) {
    return read(this._dbInfo.base, key)
  },
  async setItem(key: string, value: any) {
    const name = this._dbInfo.base + key
    const normalized = value ?? null
    return new Promise((resolve, reject) => {
      serialize(normalized, (text, error) => {
        if (error || text == null) return reject(error ?? new TypeError('Not serializable'))
        try {
          localStorage.setItem(name, text)
          resolve(normalized)
        } catch (e) {
          reject(e)
        }
      })
    })
  },
  async removeItem(key: string) {
    localStorage.removeItem(this._dbInfo.base + key)
  },
  async keys() {
    return keys(this._dbInfo.base)
  },
  async length() {
    return keys(this._dbInfo.base).length
  },
  async key(i: number) {
    return keys(this._dbInfo.base)[i] ?? null
  },
  async clear() {
    clear(this._dbInfo.base)
  },
  async iterate(fn: Function) {
    const { base } = this._dbInfo
    let i = 0
    for (const key of keys(base)) {
      const result = fn(read(base, key), key, ++i)
      if (result !== undefined) return result
    }
  },
  async dropInstance(o: CompatOptions = {}) {
    const current = this._dbInfo
    clear(
      prefix(
        o.name ?? current.name,
        o.storeName ?? (o.name === undefined ? current.storeName : undefined),
      ),
    )
  },
}
