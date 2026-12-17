import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  validCommitProfile,
  validWriterProfile,
  validTrace,
  validStartup,
  validLifecycle,
} from './check-commits.mjs'

function panel(pairs, writers) {
  const names = writers
    ? ['put', 'update', 'alternate', 'mixed']
    : ['put', 'update', 'putFour', 'updateFour']
  const timings = (factory) =>
    Object.fromEntries(
      names.map((n) => [
        n,
        Object.fromEntries(['quark', 'tracked', 'native', 'previous'].map((k) => [k, factory()])),
      ]),
    )
  return {
    pairs,
    broadcast: true,
    revision: 1 + (pairs + 4) * (writers ? 60 : 10),
    count: (pairs + 4) * (writers ? 24 : 8),
    samples: timings(() => Array(pairs).fill(1.5)),
    individual: timings(() => Array.from({ length: 4 * pairs }, (_, i) => i % 4)),
  }
}

test('older write profiles can still be validated without individual timings', () => {
  const data = panel(24, true)
  delete data.individual
  assert(validWriterProfile(data))
  assert(!validWriterProfile(data, 24, true))
  assert(validCommitProfile(panel(24, false)))
})
test('each four-call mean must agree with all individual measurements, including zero ticks', () => {
  const data = panel(40, true)
  assert(validWriterProfile(data, 40, true))
  for (const invalid of [-1, 0.5, NaN, Infinity]) {
    data.individual.alternate.quark[0] = invalid
    assert(!validWriterProfile(data, 40, true))
  }
  data.individual.alternate.quark[0] = 0
  data.individual.put.previous.pop()
  assert(!validWriterProfile(data, 40, true))
})
test('a wrong final counter or revision invalidates the run', () => {
  const data = panel(40, false)
  assert(validCommitProfile(data, 40))
  data.count--
  assert(!validCommitProfile(data, 40))
  const group = panel(40, true)
  group.revision++
  assert(!validWriterProfile(group, 40, true))
})

test('both startup rotations must include every order, even when the total count matches', () => {
  const names = ['tracked', 'native', 'quark']
  const samples = ['012', '120', '201', '102', '210', '021'].flatMap((s) =>
    s.split('').map((n) => ({ engine: names[n] })),
  )
  assert(validStartup(samples, 18))
  const two = [...samples, ...samples.slice().reverse()]
  assert(validStartup(two, 36))
  assert(!validStartup(samples, 36))
  assert(!validStartup(two, 18))
  two.splice(18, 3, ...two.slice(21, 24))
  assert(!validStartup(two, 36))
})
test('commit traces require every provider, a monotone event timeline and durable counters', () => {
  const series = () => Array.from({ length: 40 }, () => [3, 0, 0, 0.1, 0.2, 0.3, 0.3])
  const trace = {
    revision: 397,
    count: 176,
    samples: Object.fromEntries(
      ['quark', 'native', 'tracked', 'previous'].map((k) => [k, { put: series(), update: series() }]),
    ),
  }
  assert(validTrace(trace))
  assert(!validTrace({ ...trace, revision: 396 }))
  assert(!validTrace({ ...trace, count: 177 }))
  for (const value of [-1, Infinity, NaN, 0.6]) {
    trace.samples.previous.update[0][3] = value
    assert(!validTrace(trace))
  }
  trace.samples.previous.update = series()
  trace.samples.native.put.pop()
  assert(!validTrace(trace))
})

test('protocol 7 checks the grouped and alternating connections, retaining protocol 6 support', () => {
  const ops = ['put', 'update', 'updateFour', 'mixedUpdate', 'mixedPut']
  const trace = {
    revision: 793,
    count: 1056,
    samples: Object.fromEntries(
      ['quark', 'native', 'tracked', 'previous'].map((label) => [
        label,
        Object.fromEntries(
          ops.map((op) => [op, Array.from({ length: 40 }, () => [4, 0, 0, 1, 2, 3, 3])]),
        ),
      ]),
    ),
  }
  assert(validTrace(trace, 7))
  assert(!validTrace(trace, 6))
  assert(!validTrace(trace, 8))
  assert(!validTrace({ ...trace, revision: 792 }, 7))
  assert(!validTrace({ ...trace, count: 1055 }, 7))
  for (const op of ops) {
    const data = trace.samples.quark[op]
    const row = data.pop()
    assert(!validTrace(trace, 7))
    data.push(row)
  }
  trace.samples.tracked.mixedUpdate[0][4] = 0
  assert(!validTrace(trace, 7))
})

test('protocol 8 checks each extra single-write trace and excludes incomplete rounds', () => {
  const ops = ['put', 'update', 'updateFour', 'mixedUpdate', 'mixedPut']
  const trace = {
    revision: 2233,
    count: 1696,
    samples: Object.fromEntries(
      ['quark', 'native', 'tracked', 'previous'].map((engine) => [
        engine,
        Object.fromEntries(
          ops.map((op, i) => [
            op,
            Array.from({ length: i < 2 ? 200 : 40 }, () => [4, 0, 0, 1, 2, 3, 3]),
          ]),
        ),
      ]),
    ),
  }
  assert(validTrace(trace, 8))
  assert(!validTrace(trace, 7))
  assert(!validTrace({ ...trace, count: 1695 }, 8))
  assert(!validTrace({ ...trace, revision: 2232 }, 8))
  trace.samples.tracked.put.pop()
  assert(!validTrace(trace, 8))
})

test('the lifecycle comparison keeps all 40 fresh files and accounts for validation once', () => {
  const samples = Object.fromEntries(
    ['quark', 'previous', 'native', 'tracked'].map((label) => [
      label,
      Array.from({ length: 40 }, () => [10, 7, 2, label === 'tracked' ? 3 : 2]),
    ]),
  )
  assert(validLifecycle(samples))
  assert(!validLifecycle(undefined))
  assert(!validLifecycle({ ...samples, tracked: [] }))
  for (const invalid of [
    [1, 2, 3, 3],
    [2, 1, 2, 1],
    [NaN, 0, 0, 0],
    [2, 1, -1, 0],
    [1, 0, 0, 1],
  ]) {
    samples.quark[0] = invalid
    assert(!validLifecycle(samples))
  }
})
