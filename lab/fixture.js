const encoder = new TextEncoder()
export function fixture(kind, size) {
  let seed = 921351
  function random() {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return seed >>> 0
  }
  if (kind === 'binary') {
    const source = new Uint8Array(size)
    for (let i = 0; i < size; i++) source[i] = random() & 255
    return {
      source,
      verify: (value) =>
        value instanceof Uint8Array && value.length === size && source.every((v, i) => value[i] === v),
    }
  }
  const source = { rows: [], extra: '' }
  const groups = ['hardware', 'smart home', 'peripherals', 'office', 'audio', 'electronics']
  let used = JSON.stringify(source).length
  for (let i = 0; ; i++) {
    const category = groups[random() % groups.length]
    const sku = random().toString(36)
    const row = {
      id: i,
      sku,
      category,
      title: category + ' model ' + sku,
      priceCents: random() % 200000,
      active: !!(i % 3),
      tags: [category, 'stock-' + (i % 17)],
      description:
        'Available for store pickup or delivery. Batch ' + random().toString(16) + ' tracked online.',
    }
    const n = JSON.stringify(row).length + (i ? 1 : 0)
    if (used + n > size) break
    source.rows.push(row)
    used += n
  }
  source.extra = 'x'.repeat(size - used)
  const json = JSON.stringify(source)
  if (encoder.encode(json).length !== size) throw Error('Invalid fixture')
  return { source, verify: (v) => JSON.stringify(v) === json }
}
