export function validCommitProfile(result, pairs = 24) {
  return validProfile(result, pairs, 8, 10, ['put', 'update', 'putFour', 'updateFour'])
}
export function validWriterProfile(result, pairs = 24, requireIndividual = false) {
  const metrics = ['put', 'update', 'alternate', 'mixed']
  if (!validProfile(result, pairs, 24, 60, metrics)) return false
  if (!requireIndividual) return true
  return metrics.every((metric) =>
    ['quark', 'previous', 'native', 'tracked'].every((label) => {
      const times = result.individual?.[metric]?.[label]
      return (
        Array.isArray(times) &&
        times.length === pairs * 4 &&
        times.every((t) => Number.isFinite(t) && t >= 0) &&
        result.samples[metric][label].every((avg, i) => {
          const start = i * 4
          const sum = times[start] + times[start + 1] + times[start + 2] + times[start + 3]
          return Math.abs(sum / 4 - avg) < 0.00002
        })
      )
    }),
  )
}
function validProfile(result, pairs, increments, revisions, metrics) {
  return (
    result?.pairs === pairs &&
    result.count === increments * (pairs + 4) &&
    result.revision === revisions * (pairs + 4) + 1 &&
    typeof result.broadcast === 'boolean' &&
    metrics.every((k) =>
      ['quark', 'previous', 'native', 'tracked'].every((label) => {
        const values = result.samples?.[k]?.[label]
        return (
          Array.isArray(values) &&
          values.length === pairs &&
          values.every((n) => Number.isFinite(n) && n >= 0)
        )
      }),
    )
  )
}

export function validStartup(samples, count) {
  if (![18, 36].includes(count) || !Array.isArray(samples) || samples.length !== count) return false
  for (let offset = 0; offset < count; offset += 18) {
    const orders = new Set()
    for (let j = offset; j < offset + 18; j += 3) {
      const keys = samples.slice(j, j + 3).map((x) => x?.engine)
      if (!['native', 'tracked', 'quark'].every((k) => keys.includes(k))) return false
      orders.add(keys.join(','))
    }
    if (orders.size !== 6) return false
  }
  return true
}
export function validTrace(trace, protocol = 6) {
  const extended = protocol === 8
  const full = protocol === 7 || extended
  const ops = full ? ['put', 'update', 'updateFour', 'mixedUpdate', 'mixedPut'] : ['put', 'update']
  return (
    (protocol === 6 || full) &&
    trace?.revision === (extended ? 2233 : full ? 793 : 397) &&
    trace.count === (extended ? 1696 : full ? 1056 : 176) &&
    ['quark', 'previous', 'tracked', 'native'].every((k) =>
      ops.every((op) => {
        const series = trace.samples?.[k]?.[op]
        return (
          Array.isArray(series) &&
          series.length === (extended && (op === 'put' || op === 'update') ? 200 : 40) &&
          series.every(
            (row) =>
              Array.isArray(row) &&
              row.length === 7 &&
              Number.isSafeInteger(row[0]) &&
              row[0] > 0 &&
              row.slice(1).every((v, i) => Number.isFinite(v) && v >= 0 && (i === 0 || v >= row[i])),
          )
        )
      }),
    )
  )
}

export function validLifecycle(samples) {
  return ['quark', 'previous', 'native', 'tracked'].every((engine) => {
    const rows = samples?.[engine]
    return (
      Array.isArray(rows) &&
      rows.length === 40 &&
      rows.every(
        (row) =>
          Array.isArray(row) &&
          row.length === 4 &&
          row.every((v) => Number.isFinite(v) && v >= 0) &&
          row[1] <= row[0] &&
          row[3] >= row[2] &&
          ((engine !== 'quark' && engine !== 'previous') || row[3] === row[2]),
      )
    )
  })
}
