import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { JSDOM } from 'jsdom'
import { checkPublicShell, configureSlow3g, gradeVisit, observeNetwork, throttleWorker } from '../slow-3g.mjs'
import { parseEntryAssets } from '../sw-precache.mjs'

const networkProfile = {
  offline: false,
  latency: 400,
  downloadThroughput: 50000,
  uploadThroughput: 50000,
  connectionType: 'cellular3g',
}
const origin = 'https://example.invalid'
const entry = '/assets/index-12345678.js'
const style = '/assets/index-12345678.css'
const vendor = '/assets/vendor-core-12345678.js'
const declared = parseEntryAssets(`
  <script type="module" src="${entry}"></script>
  <link rel="stylesheet" href="${style}">
  <link rel="modulepreload" href="${vendor}">
  <link href="${vendor}" rel="modulepreload">
  <link rel="modulepreload" href="${entry}">
`)

const assets = { ...declared, startup: [entry, vendor, style] }

function fixture(visit, encoding = 'br') {
  const repeat = visit === 'repeat'
  const budget = (encoding === 'br' ? 150 : 175) * 1024
  function response(path, encodedBytes) {
    return {
      path, status: 200,
      source: repeat ? 'cache-storage' : 'network',
      encoding: repeat ? '' : encoding,
      encodedBytes: repeat ? 0 : encodedBytes,
    }
  }
  return {
    visit,
    readyMs: repeat ? 800 : 2500,
    controlled: repeat,
    runtimeConfigRequests: 0,
    assets,
    responses: [
      response('/login', 1500),
      response(entry, 32000),
      response(style, 29000),
      response(vendor, budget - 61000),
    ],
  }
}

function expectFailure(sample, message) {
  const report = gradeVisit(sample)
  assert.equal(report.passed, false, message)
  assert.ok(report.failures.length > 0, message)
}

test('configures 400 ms latency, 400 kilobits/s each way and 4x CPU slowdown', async () => {
  const commands = []
  await configureSlow3g({ async send(method, params) { commands.push([method, params]) } })
  const byMethod = new Map(commands)
  assert.ok(byMethod.has('Network.enable'))
  assert.deepEqual(byMethod.get('Network.emulateNetworkConditions'), networkProfile)
  assert.deepEqual(byMethod.get('Emulation.setCPUThrottlingRate'), { rate: 4 })
})

test('a failed throttle cannot silently become an unthrottled visit', async () => {
  for (const failed of ['Network.emulateNetworkConditions', 'Emulation.setCPUThrottlingRate']) {
    await assert.rejects(configureSlow3g({
      async send(method) {
        if (method === failed) throw new Error('Throttling unavailable')
      },
    }))
  }
})

for (const visit of ['cold', 'repeat']) {
  test(`${visit} accepts the exact time limit and rejects even fractional overruns`, () => {
    const sample = fixture(visit)
    const result = gradeVisit(sample)
    assert.equal(result.passed, true)
    assert.equal(result.ready_ms, sample.readyMs)
    for (const readyMs of [sample.readyMs + 0.001, NaN, Infinity, 0, -1, undefined, null]) {
      expectFailure({ ...sample, readyMs }, `invalid ready time ${readyMs}`)
    }
  })

  test(`${visit} rejects runtime configuration requests and missing counts`, () => {
    const sample = fixture(visit)
    for (const runtimeConfigRequests of [1, undefined, NaN]) {
      expectFailure({ ...sample, runtimeConfigRequests })
    }
  })

  test(`${visit} needs a single success for the document, script, style and preloaded dependency`, () => {
    const sample = fixture(visit)
    for (const response of sample.responses) {
      expectFailure({ ...sample, responses: sample.responses.filter(item => item !== response) })
      expectFailure({ ...sample, responses: [...sample.responses, response] })
      expectFailure({
        ...sample,
        responses: sample.responses.map(item => item === response ? { ...item, status: 404 } : item),
      })
    }
  })
}

for (const [encoding, kib] of [['br', 150], ['gzip', 175]]) {
  test(`${encoding} counts each declared asset once and detects one extra preloaded byte`, () => {
    const sample = fixture('cold', encoding)
    const result = gradeVisit(sample)
    assert.equal(result.passed, true)
    assert.equal(result.module_preloads, 2)
    assert.equal(result.initial_bytes, kib * 1024)
    sample.responses.find(item => item.path === vendor).encodedBytes++
    expectFailure(sample)
  })
}


for (const visit of ['cold', 'repeat']) {
  test(`${visit} includes deferred session dependencies after the login controls are ready`, () => {
    const sample = fixture(visit, 'gzip')
    const deferred = ['/assets/startup-12345678.js', '/assets/startup-12345678.css']
    sample.assets = { ...assets, startup: [...assets.startup, ...deferred] }
    const extra = visit === 'cold' ? 100 : 0
    sample.responses[1].encodedBytes -= 2 * extra
    sample.responses.push(...deferred.map(path => ({ ...sample.responses[1], path, encodedBytes: extra })))
    const result = gradeVisit({ ...sample, ...observe(sample) })
    assert.equal(result.passed, true)
    assert.equal(result.initial_assets, 5)
    assert.equal(result.login_assets, 3)
    assert.equal(result.initial_bytes, visit === 'cold' ? 175 * 1024 : 0)
    assert.equal(result.initial_bytes - result.login_bytes, 2 * extra)
    expectFailure({ ...sample, responses: sample.responses.slice(0, -1) })
    if (visit === 'cold') sample.responses.at(-1).encodedBytes++
    else sample.responses.at(-1).source = 'network'
    expectFailure(sample)
  })
}

test('an incomplete startup manifest cannot shrink the required HTML asset set', () => {
  const sample = fixture('cold')
  for (const startup of [undefined, [], [entry, style], [entry, vendor]]) {
    expectFailure({ ...sample, assets: { ...assets, startup } })
  }
})

test('a cold visit needs complete network measurements, including modulepreloads', () => {
  for (const encodedBytes of [0, -1, NaN, undefined]) {
    const sample = fixture('cold')
    sample.responses.find(item => item.path === vendor).encodedBytes = encodedBytes
    expectFailure(sample)
  }
  for (const source of ['cache-storage', 'http-cache', 'unknown']) {
    const sample = fixture('cold')
    sample.responses.find(item => item.path === vendor).source = source
    expectFailure(sample)
  }
})

test('missing manifests and mixed or unrecognized transfer encodings have no passing default', () => {
  const sample = fixture('cold')
  expectFailure({ ...sample, assets: undefined })
  expectFailure({ ...sample, assets: { ...assets, modulePreloads: undefined } })
  expectFailure({ ...sample, controlled: true })
  sample.responses.find(item => item.path === vendor).encoding = 'gzip'
  expectFailure(sample)
  for (const item of sample.responses) item.encoding = ''
  expectFailure(sample)
})

test('a controlled repeat needs Cache Storage evidence for both document and dependencies', () => {
  const sample = fixture('repeat')
  assert.equal(gradeVisit(sample).initial_bytes, 0)
  expectFailure({ ...sample, controlled: false })
  for (const source of ['network', 'http-cache', 'fallback-code', 'unknown']) {
    for (const path of ['/login', vendor]) {
      const changed = fixture('repeat')
      changed.responses.find(item => item.path === path).source = source
      expectFailure(changed, source)
    }
  }
})

// Replay protocol events through the probe's actual listeners, without Chromium.
// CDP's encodedDataLength includes transport overhead. The budget covers bodies.
function observe(sample, { onVendor, after } = {}) {
  const cdp = new EventEmitter()
  const finish = observeNetwork(cdp, origin)
  function send(requestId, url, response, outcome = 'Network.loadingFinished') {
    cdp.emit('Network.requestWillBeSent', { requestId, request: { url } })
    if (response) cdp.emit('Network.responseReceived', { requestId, response: { url, ...response } })
    const body = Number(response?.headers['Content-Length'] ?? 0)
    const encodedDataLength = response?.fromServiceWorker ? 0 : body + 300
    cdp.emit(outcome, { requestId, encodedDataLength })
  }
  for (const [i, item] of sample.responses.entries()) {
    const cached = item.source === 'cache-storage'
    const response = {
      status: item.status,
      headers: cached ? {} : {
        'Content-Encoding': item.encoding,
        'Content-Length': String(item.encodedBytes),
      },
      fromServiceWorker: cached,
      serviceWorkerResponseSource: cached ? 'cache-storage' : undefined,
    }
    if (cached && item.path === '/login') response.url = origin + '/index.html'
    const outcome = item.path === vendor ? onVendor?.(response) : undefined
    send(String(i), origin + item.path, response, outcome)
  }
  after?.(send)
  const observed = finish()
  assert.equal(cdp.eventNames().length, 0)
  return observed
}

test('CDP maps complete network and Cache Storage events into passing measurements', () => {
  for (const [visit, encoding, expected] of [['cold', 'br', 150], ['cold', 'gzip', 175], ['repeat', '', 0]]) {
    const sample = fixture(visit, encoding)
    const observed = observe(sample)
    assert.equal(observed.responses.length, 4)
    const result = gradeVisit({ ...sample, ...observed })
    assert.equal(result.passed, true)
    assert.ok(!JSON.stringify(result).includes('/assets/'))
    assert.equal(result.initial_bytes, expected * 1024)
    assert.equal(result.initial_assets, 3)
    assert.equal(result.cache_storage_hits, visit === 'repeat' ? 4 : 0)
  }
})

test('CDP counts a failed runtime-config dispatch and excludes unrelated and private data', () => {
  const sample = fixture('cold')
  const sentinel = 'SYNTHETIC-PRIVATE-SENTINEL'
  const observed = observe(sample, {
    after(send) {
      send('config', origin + '/runtime-config.js?' + sentinel, null, 'Network.loadingFailed')
      send('external', 'https://other.invalid' + vendor, { status: 200, headers: {} })
      send('query', origin + vendor + '?' + sentinel, { status: 200, headers: {} })
      send('api', origin + '/api/v2/' + sentinel, { status: 200, headers: {} })
    },
  })
  assert.equal(observed.runtimeConfigRequests, 1)
  assert.equal(observed.responses.length, 4)
  assert.ok(!JSON.stringify(observed).includes(sentinel))
  const result = gradeVisit({ ...sample, ...observed })
  assert.equal(result.passed, false)
  assert.ok(!JSON.stringify(result).includes(sentinel))
})

test('CDP response headers alone do not prove a completed transfer or a cache hit', () => {
  const cold = fixture('cold')
  for (const onVendor of [
    () => 'Network.loadingFailed',
    response => { response.fromDiskCache = true },
    response => { response.fromPrefetchCache = true },
    response => { response.url = origin + '/index.html' },
    response => { delete response.headers['Content-Length'] },
  ]) {
    expectFailure({ ...cold, ...observe(cold, { onVendor }) })
  }
  const repeat = fixture('repeat')
  const observed = observe(repeat, {
    onVendor(response) { response.serviceWorkerResponseSource = 'network' },
  })
  expectFailure({ ...repeat, ...observed })
})

// The worker runs in a different CDP target. A page throttle alone does not
// cover the worker's race between revalidation and its cached shell.
function workerSession({ installed = true, error = false } = {}) {
  const cdp = new EventEmitter()
  const worker = { targetId: 'worker', type: 'service_worker', url: origin + '/hms-static-sw.js' }
  const targetInfos = [
    { ...worker, targetId: 'different-origin', url: 'https://other.invalid/hms-static-sw.js' },
    { ...worker, targetId: 'different-type', type: 'page' },
    { ...worker, targetId: 'different-worker', url: origin + '/other.js' },
  ]
  if (installed) targetInfos.push(worker)
  const commands = []
  cdp.send = async (method, params) => {
    if (method === 'Target.getTargets') return { targetInfos }
    if (method === 'Target.attachToTarget') {
      commands.push(params)
      return { sessionId: 'selected' }
    }
    if (method === 'Target.sendMessageToTarget') {
      const command = JSON.parse(params.message)
      commands.push({ sessionId: params.sessionId, ...command })
      function reply(sessionId, id, payload) {
        cdp.emit('Target.receivedMessageFromTarget', { sessionId, message: JSON.stringify({ id, ...payload }) })
      }
      reply('unrelated', command.id, { result: {} })
      reply('selected', command.id + 1, { result: {} })
      reply('selected', command.id, error ? { error: { code: -32000 } } : { result: {} })
      return {}
    }
    throw new Error('Unexpected CDP command')
  }
  return { cdp, commands }
}

test('throttles the correct service worker and requires a matching CDP acknowledgement', async () => {
  const { cdp, commands } = workerSession()
  await throttleWorker(cdp, origin)
  assert.deepEqual(commands, [
    { targetId: 'worker', flatten: false },
    { sessionId: 'selected', id: 1, method: 'Network.emulateNetworkConditions', params: networkProfile },
  ])
  assert.equal(cdp.eventNames().length, 0)
})

test('a missing worker or rejected worker throttle fails despite other successful messages', async () => {
  for (const options of [{ installed: false }, { error: true }]) {
    const { cdp, commands } = workerSession(options)
    await assert.rejects(throttleWorker(cdp, origin))
    assert.equal(commands.length, options.error ? 2 : 0)
    assert.equal(cdp.eventNames().length, 0)
  }
})

// Use DOM form ownership, click dispatch and connection state. Supply only the
// layout, hit testing and frame clock that jsdom cannot measure.
function signInView(t) {
  const { window } = new JSDOM(`
    <form>
      <input id="email" type="email">
      <input id="password" type="password">
      <button type="button" aria-label="Show password"></button>
      <button type="submit">Sign in</button>
      <button type="submit" value="setup">Set up first passkey</button>
    </form>
  `)
  t.after(() => window.close())
  const { document } = window
  const controls = Array.from(document.forms[0].elements)
  const [email, password, toggle, submit] = controls
  for (const [i, control] of controls.entries()) {
    control.checkVisibility = () => !control.hidden
    control.getBoundingClientRect = () => ({ x: i * 100, y: 0, width: 100, height: 30 })
  }
  document.elementFromPoint = (x, y) => controls.find((control, i) =>
    x === i * 100 + 50 && y === 15 && !control.closest('[inert]')) ?? document.body
  let elapsed = 640
  const view = {
    document,
    performance: { now: () => elapsed },
    requestAnimationFrame(callback) {
      queueMicrotask(() => {
        elapsed = 656.25
        callback(elapsed)
      })
    },
  }
  return { view, email, password, toggle, submit }
}

test('the loader and a sign-in form without a working toggle cannot satisfy readiness', async t => {
  const { view } = signInView(t)
  assert.equal(await checkPublicShell(view), false)
  view.document.body.innerHTML = '<div class="hms-boot" role="status">Loading</div>'
  assert.equal(await checkPublicShell(view), false)
})

test('hidden, read-only, disabled or inert controls block the interaction check', async t => {
  const { view, email, password, toggle, submit } = signInView(t)
  let clicks = 0
  toggle.addEventListener('click', () => { clicks++ })
  for (const [element, attribute] of [
    [email, 'hidden'], [password, 'readonly'], [submit, 'disabled'], [toggle, 'inert'],
  ]) {
    element.setAttribute(attribute, '')
    assert.equal(await checkPublicShell(view), false)
    element.removeAttribute(attribute)
  }
  assert.equal(clicks, 0)
})

test('shell time is sampled on the frame after the empty password toggle works', async t => {
  const { view, password, toggle } = signInView(t)
  toggle.addEventListener('click', () => { password.type = 'text' })
  assert.equal(await checkPublicShell(view), 656.25)
  assert.equal(password.value, '')
})

test('a password input detached before the next frame is stale readiness evidence', async t => {
  const { view, password, toggle } = signInView(t)
  toggle.addEventListener('click', () => { password.type = 'text' })
  const pending = checkPublicShell(view)
  password.remove()
  assert.equal(await pending, false)
})
