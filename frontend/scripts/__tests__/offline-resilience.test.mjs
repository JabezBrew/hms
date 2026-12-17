import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import {
  checkOfflineShell, gradeOutage, measureOfflineResilience, observeDeepLink, observeOutage,
  onlyOfflineNotice, probeLink, publicShellOnly,
} from '../offline-resilience.mjs'

const origin = 'https://example.invalid'
const sentinel = '/api/offline-probe'

test('offline shell requires a visible explanation and no enabled credential or setup controls', t => {
  const { window } = new JSDOM(`
    <p role="status">You’re offline. Reconnect to sign in.</p>
    <form>
      <input id="email" disabled>
      <input id="facility-code" disabled>
      <input id="password" disabled>
      <button type="submit" disabled>Sign In</button>
      <button type="submit" value="setup" disabled>Setup</button>
    </form>
  `)
  t.after(() => window.close())
  const { document } = window
  const view = {
    document, navigator: { onLine: false }, innerHeight: 640, innerWidth: 360, performance: { now: () => 214 },
  }
  const notice = document.querySelector('p')
  const rect = { width: 300, height: 40, top: 10, left: 10, right: 310, bottom: 50 }
  notice.checkVisibility = () => !notice.hidden
  notice.getBoundingClientRect = () => rect
  assert.equal(checkOfflineShell(view), 214)
  for (const input of document.forms[0].elements) {
    input.disabled = false
    assert.equal(checkOfflineShell(view), false)
    input.disabled = true
  }
  view.navigator.onLine = true
  assert.equal(checkOfflineShell(view), false)
  view.navigator.onLine = false
  notice.hidden = true
  assert.equal(checkOfflineShell(view), false)
  notice.hidden = false
  rect.right = 420
  assert.equal(checkOfflineShell(view), false)
  rect.right = 310
  document.forms[0].remove()
  assert.equal(checkOfflineShell(view), 214)
  notice.innerText = notice.textContent
  Object.defineProperty(document.body, 'innerText', { value: notice.innerText, writable: true })
  assert.equal(onlyOfflineNotice(view), true)
  const action = document.body.appendChild(document.createElement('button'))
  assert.equal(onlyOfflineNotice(view), false)
  action.remove()
  document.body.innerText += '\nWard Board'
  assert.equal(onlyOfflineNotice(view), false)
  notice.textContent = 'Loading…'
  assert.equal(checkOfflineShell(view), false)
})

test('probe omits credentials and distinguishes real network rejection from HTTP errors or timeout', async t => {
  let response = new Response(null, { status: 204, headers: { 'X-Hms-Probe': '2', 'Cache-Control': 'private, no-store' } })
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    assert.ok(path === sentinel || path === '/index.html')
    assert.equal(init.cache, 'no-store')
    assert.equal(init.credentials, 'omit')
    assert.equal(init.referrerPolicy, 'no-referrer')
    assert.equal(init.redirect, 'error')
    assert.ok(init.signal instanceof AbortSignal)
    if (response instanceof Error) throw response
    return response
  })
  assert.equal(await probeLink(sentinel), 2)
  response = new Response(null, { status: 204, headers: { 'X-Hms-Probe': '2' } })
  assert.equal(await probeLink(sentinel), 'unexpected')
  response = new Response('synthetic', { status: 200 })
  assert.equal(await probeLink('/index.html'), 'available')
  assert.equal(response.bodyUsed, true)
  assert.equal(await probeLink(sentinel), 'unexpected')
  response = new Response(null, { status: 503 })
  assert.equal(await probeLink('/index.html'), 'unexpected')
  response = new DOMException('Synthetic', 'TimeoutError')
  assert.equal(await probeLink(sentinel), 'unexpected')
  response = new TypeError('Synthetic')
  assert.equal(await probeLink(sentinel), 'rejected')
})

test('outage counts failed dispatches independently for worker, page and synthetic API without copying URLs', () => {
  const context = new EventEmitter()
  const finish = observeOutage(context, origin)
  const dispatch = (path, worker = false, method = 'GET', errorText = 'net::ERR_INTERNET_DISCONNECTED') => {
    const req = {
      url: () => origin + path, method: () => method, serviceWorker: () => worker ? {} : null,
      failure: () => ({ errorText }),
    }
    context.emit('request', req)
    context.emit('requestfailed', req)
  }
  dispatch('/index.html')
  dispatch('/index.html', true)
  dispatch('/index.html', true, 'GET', 'net::ERR_CONNECTION_REFUSED')
  dispatch('/index.html', false, 'GET', 'net::ERR_CONNECTION_REFUSED')
  dispatch('/index.html', true, 'GET', 'net::ERR_ABORTED')
  dispatch(sentinel)
  dispatch(sentinel, false, 'GET', 'net::ERR_TIMED_OUT')
  dispatch('/api/SYNTHETIC-PRIVATE')
  dispatch('/runtime-config.js?SYNTHETIC-PRIVATE')
  dispatch('/login', false, 'POST')
  dispatch('/ward-board')
  dispatch('/ward-board', true)
  const counts = finish()
  assert.deepEqual(counts, {
    page_failures: 1, worker_failures: 1, worker_connection_refused: 1,
    probe_failures: 1, probe_requests: 2, unexpected_requests: 4,
  })
  assert.equal(context.eventNames().length, 0)
})

test('protected return permits one worker navigation, no later document, extra module or protected request', () => {
  const cdp = new EventEmitter()
  const startup = ['/assets/login.js', '/assets/start.css']
  const run = (source, extra = []) => {
    const finish = observeDeepLink(cdp, origin, { startup })
    const dispatch = (path, type) => cdp.emit('Network.requestWillBeSent', { type, request: { url: origin + path } })
    dispatch('/ward-board', 'Document')
    cdp.emit('Network.responseReceived', {
      type: 'Document', response: { status: 200, fromServiceWorker: true, serviceWorkerResponseSource: source },
    })
    for (const path of [...startup, '/assets/Timeless-Regular.woff2', '/favicon.svg']) dispatch(path)
    for (const [path, type] of extra) dispatch(path, type)
    return finish()
  }
  assert.deepEqual(run('cache-storage'), { cached_document: true, navigations: 1, extra_requests: 0 })
  assert.equal(run('network').cached_document, false)
  const unexpected = run('cache-storage', [
    ['/login', 'Document'], ['/assets/protected.js'], ['/api/synthetic'], ['/assets/login.js?extra'], ['/ward-board', 'Document'],
  ])
  assert.equal(unexpected.navigations, 2)
  assert.equal(unexpected.extra_requests, 4)
  assert.equal(cdp.eventNames().length, 0)
})

test('cache check evaluates all stores and refuses navigation paths, API responses and non-public keys', async () => {
  const key = (path, method = 'GET') => ({ url: origin + path, method })
  const cache = async keys => ({ keys: async () => keys })
  const check = (initial, extra) => publicShellOnly({
    location: { origin },
    caches: { keys: async () => ['first', 'second'], open: name => cache(name === 'first' ? initial : extra) },
  })
  const initial = [key('/index.html'), key('/assets/styles.css'), key('/assets/font.woff2')]
  assert.equal(await check(initial, [key('/assets/entry.js')]), true)
  assert.equal(await check([], []), false)
  for (const entry of [
    key('/login'), key('/ward-board'), key(sentinel), key('/assets/styles.css?extra'), key('/index.html', 'POST'),
    { url: 'https://other.invalid/index.html', method: 'GET' },
  ]) assert.equal(await check(initial, [entry]), false)
})

test('no outage run can target a live host, unrelated page or private route', async () => {
  for (const [host, path] of [
    [origin, '/login'], ['http://127.0.0.1:1234', '/other'], ['http://127.0.0.1:1234', '/login?extra'],
  ]) {
    const request = { origin: host, server: { origin: host }, page: { url: () => host + path } }
    await assert.rejects(measureOfflineResilience(request), /loopback/)
  }
})

test('grading requires before and after origin proof, two real losses, both UI transitions and public-only caches', () => {
  const online = { document: 'available', background: 'available' }
  const offline = { document: 'rejected', background: 'rejected', sentinel: 'rejected' }
  const sample = {
    before: { ...online, sentinel: 1 }, loss: offline, offline, after: { ...online, sentinel: 2 },
    lossMs: 54, recoveryMs: 84, visit: { passed: true }, deepLink: { passed: true }, publicOnly: true,
    counts: {
      page_failures: 2, worker_failures: 3, worker_connection_refused: 0,
      probe_failures: 2, probe_requests: 4, unexpected_requests: 0,
    },
  }
  const report = gradeOutage(sample)
  assert.equal(report.passed, true)
  assert.equal('before' in report, false)
  assert.equal(report.probes.recovery.fresh_response, true)
  const split = { ...sample.counts, worker_failures: 1, worker_connection_refused: 2 }
  assert.equal(gradeOutage({ ...sample, counts: split }).passed, true)
  const leak = 'SYNTHETIC-PROBE-RESULT'
  const failed = gradeOutage({ ...sample, loss: { ...offline, background: leak } })
  assert.deepEqual(failed.probes.loss, { page_rejected: true, worker_rejected: false, api_rejected: true })
  assert.equal(failed.probes.returning.worker_rejected, true)
  assert.equal(JSON.stringify(failed).includes(leak), false)
  for (const delta of [
    { after: sample.before }, { before: { ...sample.before, background: 'rejected' } },
    { loss: { ...offline, background: 'available' } }, { offline: { ...offline, sentinel: 1 } },
    { lossMs: null }, { recoveryMs: 0 }, { visit: { passed: false } }, { deepLink: undefined }, { publicOnly: false },
    { counts: { ...sample.counts, worker_failures: 2 } },
  ]) assert.equal(gradeOutage({ ...sample, ...delta }).passed, false)
  for (const field of Object.keys(sample.counts)) {
    for (const count of [undefined, -1]) {
      const counts = { ...sample.counts, [field]: count }
      assert.equal(gradeOutage({ ...sample, counts }).passed, false)
    }
  }
})
