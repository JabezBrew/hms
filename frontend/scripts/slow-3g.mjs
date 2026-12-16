// CDP takes bytes/s. 400 kilobits/s is 50,000 bytes/s in each direction.
export const SLOW_3G = Object.freeze({
  offline: false,
  latency: 400,
  downloadThroughput: 50_000,
  uploadThroughput: 50_000,
  connectionType: 'cellular3g',
})
export const CPU_RATE = 4
const MAX_MS = { cold: 2500, repeat: 800 }
const INITIAL_BYTES = { gzip: 175 * 1024, br: 150 * 1024 }
const ASSET = /^\/assets\/[\w.-]+\.(?:js|css)$/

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
  const { targetInfos } = await cdp.send('Target.getTargets')
  const worker = targetInfos.find(target =>
    target.type === 'service_worker' && target.url === origin + '/hms-static-sw.js')
  if (!worker) throw new Error('Missing HMS service worker')
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: worker.targetId, flatten: false })
  await new Promise((resolve, reject) => {
    const finish = error => {
      clearTimeout(timer)
      cdp.off('Target.receivedMessageFromTarget', ack)
      if (error) reject(error)
      else resolve()
    }
    const ack = event => {
      if (event.sessionId !== sessionId) return
      const reply = JSON.parse(event.message)
      if (reply.id !== 1) return
      finish(reply.error || !reply.result ? new Error('Worker throttle failed') : null)
    }
    const timer = setTimeout(() => finish(new Error('Worker throttle timed out')), 5000)
    cdp.on('Target.receivedMessageFromTarget', ack)
    cdp.send('Target.sendMessageToTarget', {
      sessionId,
      message: JSON.stringify({ id: 1, method: 'Network.emulateNetworkConditions', params: SLOW_3G }),
    }).catch(finish)
  })
}

// Navigation timing starts before the first byte. Record the first frame with
// an actionable public shell, including proof the empty password toggle works.
// Neither the HTML loader nor a disabled or inert sign-in form qualifies.
export function checkPublicShell(view = window) {
  const email = view.document.querySelector('form #email')
  const form = email?.form
  if (!form) return false
  const password = form.querySelector('#password[type="password"]')
  const signIn = form.querySelector('button[type="submit"]:not([value="setup"])')
  const reveal = form.querySelector('button[aria-label="Show password"]')
  const actionable = element => {
    if (!element || element.disabled || element.readOnly) return false
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    const rect = element.getBoundingClientRect()
    const hit = view.document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
    return rect.width > 0 && rect.height > 0 && element.contains(hit)
  }
  if (![email, password, signIn, reveal].every(actionable)) return false
  reveal.click()
  return new Promise(resolve => view.requestAnimationFrame(() => {
    resolve(password.isConnected && password.type === 'text' ? view.performance.now() : false)
  }))
}

function responseSource(response, cached) {
  if (response.fromServiceWorker) return response.serviceWorkerResponseSource || 'unknown'
  if (cached || response.fromDiskCache || response.fromPrefetchCache) return 'http-cache'
  return 'network'
}

// Track only the public document and build assets. Never retain request data,
// API URLs, cookies or response headers in the evidence.
export function observeNetwork(cdp, origin) {
  const requested = new Map()
  const pending = new Map()
  const cached = new Set()
  const responses = []
  let runtimeConfigRequests = 0

  function onRequest({ requestId, request }) {
    const { origin: host, pathname, search, hash } = new URL(request.url)
    if (pathname === '/runtime-config.js') runtimeConfigRequests++
    if (host === origin && !search && !hash && (pathname === '/login' || ASSET.test(pathname))) {
      requested.set(requestId, pathname)
    }
  }
  function onCached({ requestId }) {
    cached.add(requestId)
  }
  function onResponse({ requestId, response }) {
    const { origin: host, pathname, search, hash } = new URL(response.url)
    const path = requested.get(requestId)
    if (!path || host !== origin || search || hash) return
    // The worker stores only canonical /index.html, never a navigation path.
    if (pathname !== path && !(response.fromServiceWorker && path === '/login' && pathname === '/index.html')) return
    const headers = Object.entries(response.headers)
    const header = name => headers.find(([key]) => key.toLowerCase() === name)?.[1]
    pending.set(requestId, {
      path,
      status: response.status,
      source: responseSource(response, cached.has(requestId)),
      encoding: header('content-encoding') || '',
      encodedBytes: Number(header('content-length') || 0),
    })
  }
  function onFinished({ requestId, encodedDataLength }) {
    const record = pending.get(requestId)
    if (!record) return
    // The isolated origin sends exact Content-Length. CDP's total includes
    // headers, and a memory-cache hit must never qualify as a cold transfer.
    if (record.source === 'network' && !(encodedDataLength >= record.encodedBytes)) {
      record.source = 'unknown'
    }
    responses.push(record)
    pending.delete(requestId)
  }

  cdp.on('Network.requestWillBeSent', onRequest)
  cdp.on('Network.requestServedFromCache', onCached)
  cdp.on('Network.responseReceived', onResponse)
  cdp.on('Network.loadingFinished', onFinished)
  return () => {
    cdp.off('Network.requestWillBeSent', onRequest)
    cdp.off('Network.requestServedFromCache', onCached)
    cdp.off('Network.responseReceived', onResponse)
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
  if (!valid || [...login].some(path => !initial.has(path))) failures.add('initial_manifest')
  const encodings = new Set()
  let bytes = 0
  let loginBytes = 0
  let cacheHits = 0
  for (const path of ['/login', ...initial]) {
    if (path !== '/login' && !ASSET.test(path)) failures.add('initial_manifest')
    const matching = responses?.filter(record => record.path === path) ?? []
    if (matching.length !== 1 || matching[0].status !== 200) {
      failures.add('initial_response')
      continue
    }
    const [record] = matching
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
  const [encoding] = encodings
  if (cold && (encodings.size !== 1 || !Object.hasOwn(INITIAL_BYTES, encoding))) failures.add('transfer_encoding')
  const maxBytes = cold ? (Object.hasOwn(INITIAL_BYTES, encoding) ? INITIAL_BYTES[encoding] : null) : 0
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
    cache_storage_hits: cacheHits,
  }
}
