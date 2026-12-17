import {
  CPU_RATE, OFFLINE, SLOW_3G, checkPublicShell, gradeVisit, observeNetwork,
  throttleWorker, throttleWorkerOffline,
} from './slow-3g.mjs'

// Both a live tab losing its link and a new offline document must explain
// the outage. A blank loader, a hidden notice or an active submit fails.
export function checkOfflineShell(view = window) {
  if (view.navigator.onLine !== false) return false
  const notice = [...view.document.querySelectorAll('[role="alert"], [role="status"]')].some(node => {
    if (!/\boffline\b/i.test(node.textContent)
        || !node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    const rect = node.getBoundingClientRect()
    return rect.height > 0 && rect.width > 0 && rect.top >= 0 && rect.bottom <= view.innerHeight
      && rect.left >= 0 && rect.right <= view.innerWidth
  })
  const controls = view.document.querySelectorAll(
    '#email, #password, #facility-code, form button[type="submit"], form button:not([type]), form input[type="submit"]',
  )
  return notice && [...controls].every(node => node.matches(':disabled') || node.closest('[inert]'))
    ? view.performance.now() : false
}

// Executed inside both Chrome targets. The fixed public GET is a subresource,
// so the worker's navigation fallback cannot satisfy it. The loopback-only
// sentinel has no body and a new integer header on each origin response.
export async function probeLink(path) {
  try {
    const response = await fetch(path, {
      cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    if (path === '/index.html') {
      if (response.status !== 200 || !response.body) return 'unexpected'
      // Finish the public transfer before the test server disconnects.
      // Discard the stream without retaining its contents.
      await response.body.pipeTo(new WritableStream())
      return 'available'
    }
    const sequence = Number(response.headers.get('X-Hms-Probe'))
    return response.status === 204 && Number.isSafeInteger(sequence) && sequence > 0
      && /\bno-store\b/i.test(response.headers.get('Cache-Control')) ? sequence : 'unexpected'
  } catch (error) {
    return error.name === 'TypeError' ? 'rejected' : 'unexpected'
  }
}

async function sample(page, worker) {
  const [document, background, sentinel] = await Promise.all([
    page.evaluate(probeLink, '/index.html'),
    worker.evaluate(probeLink, '/index.html'),
    page.evaluate(probeLink, '/api/offline-probe'),
  ])
  return { document, background, sentinel }
}

// Return aggregate counts only, including failed dispatches. Never inspect
// form values, payloads or credentials, or retain a request object or URL.
export function observeOutage(context, origin) {
  const counts = {
    unexpected_requests: 0, probe_requests: 0, page_failures: 0, worker_failures: 0, probe_failures: 0,
    worker_connection_refused: 0,
  }
  function request(req) {
    const url = new URL(req.url())
    if (req.method() !== 'GET' || url.origin !== origin || url.pathname === '/runtime-config.js') {
      counts.unexpected_requests++
    } else if (url.href === origin + '/api/offline-probe' && !req.serviceWorker()) {
      counts.probe_requests++
    } else if (/^\/api(?:\/|$)/i.test(url.pathname)
        || (url.pathname === '/ward-board' && req.serviceWorker())) counts.unexpected_requests++
  }
  function failed(req) {
    const error = req.failure()?.errorText
    if (error === 'net::ERR_CONNECTION_REFUSED' && req.url() === origin + '/index.html' && req.serviceWorker()) {
      counts.worker_connection_refused++
    }
    if (error !== 'net::ERR_INTERNET_DISCONNECTED') return
    if (req.url() === origin + '/index.html') {
      if (req.serviceWorker()) counts.worker_failures++
      else counts.page_failures++
    }
    if (req.url() === origin + '/api/offline-probe') counts.probe_failures++
  }
  context.on('request', request)
  context.on('requestfailed', failed)
  return () => {
    context.off('request', request)
    context.off('requestfailed', failed)
    return counts
  }
}

async function shellTime(page, check) {
  try {
    const ready = await page.waitForFunction(check, undefined, { timeout: 2500 })
    return await ready.jsonValue()
  } catch (error) {
    // Continue collecting both outage and recovery evidence on an old build.
    if (error.name === 'TimeoutError') return null
    throw error
  }
}

async function returningVisit(page, cdp, origin, assets) {
  const finish = observeNetwork(cdp, origin)
  let response, readyMs, observed
  try {
    response = await page.goto(origin + '/login', { waitUntil: 'commit' })
    readyMs = await shellTime(page, checkOfflineShell)
    await page.waitForLoadState('load')
    await page.waitForFunction(required => required.every(path =>
      performance.getEntriesByName(location.origin + path, 'resource').some(entry => entry.responseEnd > 0)
    ), assets.startup)
  } finally {
    observed = finish()
  }
  // Require the existing repeat budget and completed Cache Storage responses
  // for the entire startup graph, even after the notice appears.
  return gradeVisit({ visit: 'repeat', readyMs, assets, controlled: response.fromServiceWorker(), ...observed })
}

async function checkRecovery(page) {
  const ready = await shellTime(page, checkPublicShell)
  return ready !== null && await page.evaluate(() => navigator.onLine === true
    && ![...document.querySelectorAll('[role="alert"], [role="status"]')].some(node => /\boffline\b/i.test(node.textContent))
    && ['#facility-code', 'button[value="setup"]'].every(selector => document.querySelector(selector)?.matches(':enabled')))
}

async function prepareOfflineTab(context, page, workerCdp, origin) {
  const cdp = await context.newCDPSession(page)
  await cdp.send('Network.enable')
  await cdp.send('Network.emulateNetworkConditions', OFFLINE)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU_RATE })
  // A new page can reset Chromium's separate service-worker profile. Never
  // infer that it is still offline from the page's network state.
  await throttleWorkerOffline(workerCdp, origin)
  return cdp
}

export function onlyOfflineNotice(view = window) {
  const { document } = view
  const notice = document.querySelector('[role="status"], [role="alert"]')
  return view.navigator.onLine === false && /\boffline\b/i.test(notice?.innerText)
    && /\bsign in\b/i.test(notice.innerText) && document.body.innerText.trim() === notice.innerText.trim()
    && document.querySelectorAll('form, input, button, select, textarea, a[href], [role="button"], [contenteditable]').length === 0
}

// The synthetic document request must go to the worker exactly once. Only
// the canonical shell can satisfy it. The router must switch to sign-in
// without requesting a protected module, an API or another document.
export function observeDeepLink(cdp, origin, assets) {
  let navigations = 0
  let extraRequests = 0
  let cached = false
  function dispatch({ request, type }) {
    const url = new URL(request.url)
    if (type === 'Document' && url.href === origin + '/ward-board') navigations++
    else if (url.origin !== origin || url.search || url.hash || (!assets.startup.includes(url.pathname)
        && !/^\/(?:assets\/[\w.-]+\.woff2|favicon[\w.-]*)$/.test(url.pathname))) extraRequests++
  }
  function response({ response, type }) {
    if (type === 'Document') cached = response.status === 200 && response.fromServiceWorker === true
      && response.serviceWorkerResponseSource === 'cache-storage'
  }
  cdp.on('Network.requestWillBeSent', dispatch)
  cdp.on('Network.responseReceived', response)
  return () => {
    cdp.off('Network.requestWillBeSent', dispatch)
    cdp.off('Network.responseReceived', response)
    return { cached_document: cached, navigations, extra_requests: extraRequests }
  }
}

async function checkDeepLink(context, origin, assets, workerCdp, worker) {
  const page = await context.newPage()
  try {
    const cdp = await prepareOfflineTab(context, page, workerCdp, origin)
    const finish = observeDeepLink(cdp, origin, assets)
    await page.goto(origin + '/ward-board', { waitUntil: 'load' })
    const ready = await shellTime(page, checkOfflineShell)
    const redirected = page.url() === origin + '/login'
    const notice = await page.evaluate(onlyOfflineNotice)
    const requests = finish()
    const workerRejected = await worker.evaluate(probeLink, '/index.html') === 'rejected'
    return {
      passed: ready !== null && redirected && notice && requests.cached_document && workerRejected
        && requests.navigations === 1 && requests.extra_requests === 0,
      login_redirect: redirected, notice_only: notice, worker_rejected: workerRejected, ...requests,
    }
  } finally {
    await page.close()
  }
}

export async function publicShellOnly(view = window) {
  let shell = false
  for (const name of await view.caches.keys()) {
    const cache = await view.caches.open(name)
    for (const key of await cache.keys()) {
      const url = new URL(key.url)
      if (url.origin !== view.location.origin || url.search || url.hash || key.method !== 'GET'
          || !/^\/(?:index\.html|assets\/[\w.-]+\.(?:js|css|woff2))$/.test(url.pathname)) return false
      if (url.pathname === '/index.html') shell = true
    }
  }
  return shell
}

export function gradeOutage({ lossMs, recoveryMs, visit, deepLink, before, loss, offline, after, publicOnly, counts }) {
  // Keep the phase and target of a failed probe visible without returning
  // response data, browser exceptions, sequence values or request details.
  const disconnected = result => ({
    page_rejected: result.document === 'rejected',
    worker_rejected: result.background === 'rejected',
    api_rejected: result.sentinel === 'rejected',
  })
  const connected = result => ({
    page_reached: result.document === 'available',
    worker_reached: result.background === 'available',
    api_reached: Number.isSafeInteger(result.sentinel) && result.sentinel > 0,
  })
  const probes = {
    before: connected(before), loss: disconnected(loss), returning: disconnected(offline),
    recovery: { ...connected(after), fresh_response: after.sentinel === before.sentinel + 1 },
  }
  const complete = state => Object.values(state).every(Boolean)
  const failures = []
  if (!Number.isFinite(lossMs) || lossMs <= 0) failures.push('loss_ui')
  if (visit.passed !== true) failures.push('returning_shell')
  if (deepLink?.passed !== true) failures.push('protected_return')
  if (!Number.isFinite(recoveryMs) || recoveryMs <= 0) failures.push('recovery_ui')
  if (!complete(probes.before) || !complete(probes.recovery)) failures.push('online_probe')
  if (!complete(probes.loss) || !complete(probes.returning) || counts.page_failures !== 2
      || ![counts.worker_failures, counts.worker_connection_refused].every(n => Number.isSafeInteger(n) && n >= 0)
      || counts.worker_failures + counts.worker_connection_refused < 3
      || counts.probe_failures !== 2) failures.push('offline_probe')
  if (counts.unexpected_requests !== 0 || counts.probe_requests !== 4) failures.push('unexpected_dispatch')
  if (publicOnly !== true) failures.push('cache_scope')
  return {
    passed: failures.length === 0, failures, returning: visit, loss_ms: lossMs, recovery_ms: recoveryMs,
    public_cache_only: publicOnly, deep_link: deepLink, probes, ...counts,
  }
}

export async function measureOfflineResilience({ context, browser, server, origin, assets, page }) {
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || page.url() !== origin + '/login' || server?.origin !== origin) {
    throw new Error('Expected isolated loopback sign-in')
  }
  const worker = context.serviceWorkers().find(target => target.url() === origin + '/hms-static-sw.js')
  const workerCdp = await browser.newBrowserCDPSession()
  const liveCdp = await context.newCDPSession(page)
  const finish = observeOutage(context, origin)
  let returning
  try {
    // The repeat interaction left the empty password visible. Restore the
    // initial state so both tabs must demonstrate a working toggle again.
    await page.locator('button[aria-label="Hide password"]').click()
    const before = await sample(page, worker)
    // A document commit can clear the service worker's CDP override. Close
    // the isolated origin too so that even a reset worker has no network.
    await server.disconnect()
    const start = await page.evaluate(() => performance.now())
    await context.setOffline(true)
    await throttleWorkerOffline(workerCdp, origin)
    await liveCdp.send('Network.emulateNetworkConditions', OFFLINE)
    const lost = await shellTime(page, checkOfflineShell)
    const loss = await sample(page, worker)

    returning = await context.newPage()
    const cdp = await prepareOfflineTab(context, returning, workerCdp, origin)
    const visit = await returningVisit(returning, cdp, origin, assets)
    const offline = await sample(returning, worker)
    const deepLink = await checkDeepLink(context, origin, assets, workerCdp, worker)
    await server.reconnect()
    const recoveredAt = performance.now()
    await context.setOffline(false)
    await throttleWorker(workerCdp, origin)
    await Promise.all([cdp, liveCdp].map(target => target.send('Network.emulateNetworkConditions', SLOW_3G)))
    const recovered = await Promise.all([page, returning].map(checkRecovery))
    const recoveryMs = recovered.every(Boolean) ? performance.now() - recoveredAt : null
    const after = await sample(returning, worker)
    const publicOnly = await returning.evaluate(publicShellOnly)
    return gradeOutage({
      lossMs: lost === null ? null : lost - start, recoveryMs, visit, deepLink, before, loss, offline, after, publicOnly,
      counts: finish(),
    })
  } finally {
    finish()
    await context.setOffline(false)
    await returning?.close()
    await workerCdp.detach()
    await liveCdp.detach()
  }
}
