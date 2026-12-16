// CDP takes bytes/s. 400 kilobits/s is 50,000 bytes/s in each direction.
export const SLOW_3G = Object.freeze({
  offline: false,
  latency: 400,
  downloadThroughput: 50_000,
  uploadThroughput: 50_000,
  connectionType: 'cellular3g',
})
export const OFFLINE = Object.freeze({
  offline: true,
  latency: 0,
  downloadThroughput: 0,
  uploadThroughput: 0,
  connectionType: 'none',
})
export const CPU_RATE = 4
const MAX_MS = { cold: 2500, repeat: 800 }
const INITIAL_BYTES = { gzip: 175 * 1024, br: 150 * 1024 }
const ASSET = /^\/assets\/[\w.-]+\.(?:js|css)$/
const SOURCES = new Set(['network', 'worker-network', 'cache-storage', 'http-cache', 'fallback-code'])

export async function configureSlow3g(cdp) {
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', SLOW_3G)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_RATE })
}

// The service worker is a separate CDP target. Without throttling its own
// network, a loopback revalidation can win the worker's 60 ms cache race.
// Playwright exposes page/frame sessions only, so address this worker through
// the browser session and require the inner command to acknowledge success.
export async function throttleWorker(cdp, origin) {
  await configureWorker(cdp, origin)
}

async function configureWorker(cdp, origin) {
  const { sessionId, send } = await workerSession(cdp, origin)
  await send('Network.enable')
  const { offline, ...profile } = SLOW_3G
  const { ruleIds } = await send('Network.emulateNetworkConditionsByRule', {
    offline, matchedNetworkConditions: [{ urlPattern: '', ...profile }],
  })
  if (!Array.isArray(ruleIds) || ruleIds.length !== 1 || typeof ruleIds[0] !== 'string' || !ruleIds[0]) {
    throw new Error('Missing worker throttle rule')
  }
  await send('Network.overrideNetworkState', SLOW_3G)
  return { sessionId, ruleId: ruleIds[0] }
}

// CDP ExtraInfo may arrive before dispatch. Join on the opaque request ID
// in memory and expose only aggregate counts for the canonical public shell.
export async function throttleWorkerObserved(cdp, origin) {
  const { sessionId, ruleId } = await configureWorker(cdp, origin)
  return () => {
    const requests = new Set()
    const extra = new Set()
    const matched = new Set()
    const revalidated = new Set()
    let invalid = false
    const track = event => {
      if (event.sessionId !== sessionId) return
      const message = parseWorkerMessage(event)
      if (!message) {
        invalid = true
        return
      }
      const { method, params } = message
      if (typeof params?.requestId !== 'string' || !params.requestId) return
      const { requestId } = params
      if (method === 'Network.requestWillBeSent' && params.request?.url === origin + '/index.html') {
        if (requests.has(requestId) || params.request.method !== 'GET') invalid = true
        requests.add(requestId)
      }
      if (method === 'Network.requestWillBeSentExtraInfo') {
        extra.add(requestId)
        if (params.appliedNetworkConditionsId === ruleId) matched.add(requestId)
      }
      if (method === 'Network.responseReceivedExtraInfo' && params.statusCode === 304) {
        revalidated.add(requestId)
      }
    }
    cdp.on('Target.receivedMessageFromTarget', track)
    return () => {
      cdp.off('Target.receivedMessageFromTarget', track)
      if (invalid) throw new Error('Invalid worker network evidence')
      const count = events => [...requests].filter(id => events.has(id)).length
      return {
        requests: requests.size, extra_info: count(extra), matched: count(matched), revalidated: count(revalidated),
      }
    }
  }
}

export async function throttleWorkerOffline(cdp, origin) {
  const { send } = await workerSession(cdp, origin)
  await send('Network.emulateNetworkConditions', OFFLINE)
}

function parseWorkerMessage(event) {
  try {
    const reply = JSON.parse(event.message)
    return reply && typeof reply === 'object' && !Array.isArray(reply) ? reply : null
  } catch {
    return null
  }
}

async function workerSession(cdp, origin) {
  const { targetInfos } = await cdp.send('Target.getTargets')
  const workers = targetInfos.filter(target =>
    target.type === 'service_worker' && target.url === origin + '/hms-static-sw.js')
  if (workers.length !== 1) throw new Error('Expected one HMS service worker')
  const [worker] = workers
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: worker.targetId, flatten: false })
  if (typeof sessionId !== 'string' || !sessionId) throw new Error('Missing worker session')
  let sequence = 0
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence
    const finish = (error, result) => {
      clearTimeout(timer)
      cdp.off('Target.receivedMessageFromTarget', ack)
      if (error) reject(error)
      else resolve(result)
    }
    const ack = event => {
      if (event.sessionId !== sessionId) return
      const reply = parseWorkerMessage(event)
      if (!reply) return finish(new Error('Invalid worker acknowledgement'))
      if (reply.id !== id) return
      const valid = reply.result && typeof reply.result === 'object' && !Array.isArray(reply.result)
      finish(reply.error || !valid ? new Error('Worker throttle failed') : null, reply.result)
    }
    const timer = setTimeout(() => finish(new Error('Worker throttle timed out')), 5000)
    cdp.on('Target.receivedMessageFromTarget', ack)
    cdp.send('Target.sendMessageToTarget', {
      sessionId,
      message: JSON.stringify({ id, method, params }),
    }).catch(finish)
  })
  return { sessionId, send }
}

// Navigation timing starts before the first byte. Record the first frame with
// an actionable public shell, including proof the empty password toggle works.
// Neither the HTML loader nor a disabled or inert sign-in form qualifies.
export function checkPublicShell(view = window) {
  const email = view.document.querySelector('form input#email[type="email"]')
  const form = email?.form
  if (!form) return false
  const password = form.querySelector('#password[type="password"]')
  const signIn = form.querySelector('button[type="submit"]:not([value="setup"])')
  const reveal = form.querySelector('button[type="button"][aria-label="Show password"]')
  const actionable = element => {
    if (!element?.isConnected || element.form !== form || element.matches(':disabled') || element.readOnly) return false
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    const rect = element.getBoundingClientRect()
    const hit = view.document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
    return rect.width > 0 && rect.height > 0 && element.contains(hit)
  }
  const controls = [email, password, signIn, reveal]
  const facility = form.querySelector('#facility-code')
  if (facility) controls.push(facility)
  const ready = () => controls.every(actionable) && email.value === '' && password.value === ''
  if (!ready()) return false
  reveal.click()
  return new Promise(resolve => view.requestAnimationFrame(() => {
    resolve(password.type === 'text' && ready() ? view.performance.now() : false)
  }))
}

function responseSource(response, cached) {
  if (response.fromServiceWorker) {
    const source = response.serviceWorkerResponseSource
    if (source === 'network') return 'worker-network'
    return SOURCES.has(source) ? source : 'unknown'
  }
  if (cached || response.fromDiskCache || response.fromPrefetchCache) return 'http-cache'
  return 'network'
}

// Track only the public document and build assets. Never retain request data,
// API URLs, cookies or response headers in the evidence.
export function observeNetwork(cdp, origin) {
  const pending = new Map()
  const responses = []
  let runtimeConfigRequests = 0

  function onRequest({ requestId, request, timestamp }) {
    // Redirects reuse request IDs. A failed, redirected or unfinished
    // dispatch must not disappear behind a later successful retry.
    pending.delete(requestId)
    const { origin: host, pathname, search, hash } = new URL(request.url)
    if (pathname === '/runtime-config.js') runtimeConfigRequests++
    if (host === origin && !search && !hash && (pathname === '/login' || ASSET.test(pathname))) {
      const record = { path: pathname, started: timestamp }
      responses.push(record)
      pending.set(requestId, { record })
    }
  }
  function onCached({ requestId }) {
    const request = pending.get(requestId)
    if (request) request.cached = true
  }
  function onResponse({ requestId, response, timestamp }) {
    const request = pending.get(requestId)
    if (!request) return
    const { origin: host, pathname, search, hash } = new URL(response.url)
    const { path } = request.record
    if (host !== origin || search || hash) return
    // The worker stores only canonical /index.html, never a navigation path.
    if (pathname !== path && !(response.fromServiceWorker && path === '/login' && pathname === '/index.html')) return
    const headers = Object.entries(response.headers ?? {})
    const header = name => headers.find(([key]) => key.toLowerCase() === name)?.[1]
    const length = header('content-length')
    request.reply = {
      headersAt: timestamp,
      status: response.status,
      source: responseSource(response, request.cached),
      encoding: header('content-encoding') || '',
      encodedBytes: typeof length === 'string' && /^[0-9]+$/.test(length) ? Number(length) : 0,
    }
  }
  function onFailed({ requestId }) {
    pending.delete(requestId)
  }
  function onFinished({ requestId, encodedDataLength, timestamp }) {
    const request = pending.get(requestId)
    pending.delete(requestId)
    if (!request?.reply || !Number.isSafeInteger(encodedDataLength) || encodedDataLength < 0) return
    const { record, reply } = request
    Object.assign(record, reply, { finished: timestamp })
    // The isolated origin sends exact Content-Length. CDP's total includes
    // headers, and a memory-cache hit must never qualify as a cold transfer.
    if (record.source === 'network' && (request.cached || encodedDataLength < record.encodedBytes)) {
      record.source = 'unknown'
    }
  }

  cdp.on('Network.requestWillBeSent', onRequest)
  cdp.on('Network.requestServedFromCache', onCached)
  cdp.on('Network.responseReceived', onResponse)
  cdp.on('Network.loadingFailed', onFailed)
  cdp.on('Network.loadingFinished', onFinished)
  return () => {
    cdp.off('Network.requestWillBeSent', onRequest)
    cdp.off('Network.requestServedFromCache', onCached)
    cdp.off('Network.responseReceived', onResponse)
    cdp.off('Network.loadingFailed', onFailed)
    cdp.off('Network.loadingFinished', onFinished)
    return { runtimeConfigRequests, responses }
  }
}

export function gradeVisit({ visit, readyMs, assets, responses, runtimeConfigRequests, controlled }) {
  const failures = new Set()
  const cold = visit === 'cold'
  const limit = cold ? MAX_MS.cold : MAX_MS.repeat
  if (!cold && visit !== 'repeat') failures.add('invalid_visit')
  if (!(Number.isFinite(readyMs) && readyMs > 0 && readyMs <= limit)) failures.add('shell_ready')
  if (controlled !== (visit === 'repeat')) failures.add('worker_control')
  if (runtimeConfigRequests !== 0) failures.add('runtime_config_request')

  const { scripts, styles, modulePreloads, startup } = assets || {}
  const valid = [scripts, styles, modulePreloads, startup].every(Array.isArray) && scripts.length > 0
  // The generated startup graph includes the login entry plus session JS/CSS.
  // A stale worker that omits even one HTML preload must fail.
  const login = new Set(valid ? [...scripts, ...styles, ...modulePreloads] : [])
  const initial = new Set(valid ? startup : [])
  if (!valid || [...login].some(path => !initial.has(path))
      || [...initial].some(path => typeof path !== 'string' || !ASSET.test(path))) failures.add('initial_manifest')
  const encodings = new Set()
  let bytes = 0
  let loginBytes = 0
  let cacheHits = 0
  let documentSource = 'missing'
  let started
  let headersMs = null
  let completed = 0
  const initialSources = {}
  for (const path of ['/login', ...initial]) {
    const matching = Array.isArray(responses) ? responses.filter(record => record?.path === path) : []
    if (matching.length !== 1 || matching[0].status !== 200) {
      failures.add('initial_response')
      continue
    }
    const [record] = matching
    const source = SOURCES.has(record.source) ? record.source : 'unknown'
    if (path === '/login') {
      documentSource = source
      started = record.started
      if (Number.isFinite(started) && Number.isFinite(record.headersAt) && record.headersAt >= started) {
        headersMs = (record.headersAt - started) * 1000
      }
    } else initialSources[source] = (initialSources[source] ?? 0) + 1
    if (!Number.isFinite(record.finished) || !Number.isFinite(started) || record.finished < started) {
      failures.add('transfer_timing')
    } else completed = Math.max(completed, record.finished)
    if (record.source !== (cold ? 'network' : 'cache-storage')) failures.add('response_source')
    if (record.source === 'cache-storage') cacheHits++
    if (record.source !== 'network') continue
    if (!Number.isSafeInteger(record.encodedBytes) || record.encodedBytes <= 0) {
      failures.add('transfer_size')
      continue
    }
    if (path !== '/login') {
      encodings.add(record.encoding)
      bytes += record.encodedBytes
      if (login.has(path)) loginBytes += record.encodedBytes
    }
  }
  if (headersMs === null) failures.add('transfer_timing')
  const [encoding] = encodings
  const validEncoding = encodings.size === 1 && typeof encoding === 'string' && Object.hasOwn(INITIAL_BYTES, encoding)
  if (cold && !validEncoding) failures.add('transfer_encoding')
  const maxBytes = cold ? (validEncoding ? INITIAL_BYTES[encoding] : null) : 0
  if (bytes > maxBytes) failures.add('transfer_budget')

  return {
    passed: failures.size === 0,
    failures: [...failures],
    ready_ms: Number.isFinite(readyMs) ? readyMs : null,
    ready_budget_ms: limit,
    login_assets: login.size,
    login_bytes: loginBytes,
    initial_assets: initial.size,
    module_preloads: valid ? new Set(modulePreloads).size : 0,
    initial_bytes: bytes,
    initial_budget_bytes: maxBytes ?? null,
    runtime_config_requests: Number.isSafeInteger(runtimeConfigRequests) ? runtimeConfigRequests : null,
    controlled: controlled === true,
    document_source: documentSource,
    document_headers_ms: headersMs,
    startup_complete_ms: failures.has('initial_response') || failures.has('transfer_timing')
      ? null : (completed - started) * 1000,
    initial_sources: initialSources,
    cache_storage_hits: cacheHits,
  }
}
