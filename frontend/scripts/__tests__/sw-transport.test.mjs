import assert from 'node:assert/strict'
import { test } from 'node:test'
import { observeWorkerShell } from '../sw-transport.mjs'

const origin = 'https://example.invalid'
const canonical = origin + '/index.html'

function fixture(t) {
  const entries = [{ name: canonical, startTime: 0, duration: 1000, initiatorType: 'fetch' }]
  t.mock.method(performance, 'getEntriesByName', (name, type) => {
    assert.equal(type, 'resource')
    assert.equal(name, canonical)
    return entries.filter(entry => entry.name === name)
  })
  const worker = {
    url: () => origin + '/hms-static-sw.js',
    evaluate: async (read, options) => read(options),
  }
  const context = {
    serviceWorkers: () => [
      { url: () => 'https://other.invalid/hms-static-sw.js' },
      { url: () => origin + '/other.js' },
      worker,
    ],
  }
  const add = (duration, extra) => entries.push({
    name: canonical, startTime: performance.now(), initiatorType: 'fetch', duration, ...extra,
  })
  return { worker, context, add }
}

test('reports only the new canonical worker fetch, preserving sub-threshold timing', async t => {
  const { context, add } = fixture(t)
  const finish = await observeWorkerShell(context, origin)
  add(800, { name: canonical + '?probe=other' })
  add(800, { name: origin + '/login' })
  add(800, { initiatorType: 'script' })
  add(399.875, { detail: 'not-for-output' })
  assert.deepEqual(await finish(), { requests: 1, duration_ms: 399.875 })
})

test('waits for background revalidation after a quick cache hit', async t => {
  const { context, add } = fixture(t)
  const finish = await observeWorkerShell(context, origin)
  const result = finish()
  add(406)
  assert.deepEqual(await result, { requests: 1, duration_ms: 406 })
})

test('rejects absent or ambiguous worker selection', async t => {
  const { worker } = fixture(t)
  for (const workers of [[], [worker, worker]]) {
    await assert.rejects(observeWorkerShell({ serviceWorkers: () => workers }, origin), /one active/)
  }
})

test('install timing, a changed worker clock and an unavailable worker cannot serve as evidence', async t => {
  const { context, worker } = fixture(t)
  const finish = await observeWorkerShell(context, origin, 20)
  await assert.rejects(finish(), /Missing worker shell/)
  worker.evaluate = async () => ({ clock: -1, requests: 1, duration: 450 })
  await assert.rejects(finish(), /restarted/)
  worker.evaluate = () => new Promise(() => {})
  await assert.rejects(finish(), /timing unavailable/)
  await assert.rejects(observeWorkerShell(context, origin, 20), /timing unavailable/)
})

test('ambiguous and malformed resource timing fail closed', async t => {
  const { context, add } = fixture(t)
  for (const durations of [[400, 450], [-1], [NaN], [Infinity], [undefined]]) {
    const finish = await observeWorkerShell(context, origin)
    for (const duration of durations) add(duration)
    await assert.rejects(finish(), /Invalid worker shell/)
  }
})
