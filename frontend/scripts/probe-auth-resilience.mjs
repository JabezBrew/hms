// Exercise the built workspace with a synthetic account on an isolated loopback origin.
// Keep request bodies, browser errors and fixture identities out of all output.
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { startPerfServer } from './perf-server.mjs'
import { fixtureClock, networkDecision, token } from '../src/features/auth/__tests__/fixtures.js'

const report = {
  stage: 'boot', refresh: 0, checks: 0, searches: 0, optionalReads: 0, blockedSockets: 0,
  external: 0, unexpectedWrites: 0, unexpectedResources: 0, errors: 0,
  portal: false, offline: false, awaitingApproval: false, restored: false, denied: false,
}
let browser, context, server
const approval = Promise.withResolvers()
const received = Promise.withResolvers()
let offline = false
const deadline = 8000
const draft = '> Settings'
const headers = { 'Cache-Control': 'private, no-store' }

async function probe() {
  server = await startPerfServer()
  const { origin } = server
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const shell = await fetch(origin + '/index.html', { redirect: 'error' })
  assert.equal(shell.status, 200)
  const html = await shell.text()
  const csp = shell.headers.get('content-security-policy')
  assert(csp)
  let identity
  report.stage = 'browser'
  browser = await chromium.launch({ headless: true })
  context = await browser.newContext({
    serviceWorkers: 'block', reducedMotion: 'reduce', viewport: { width: 1366, height: 768 },
  })
  context.setDefaultTimeout(deadline)
  await context.routeWebSocket(/.*/, async socket => {
    report.blockedSockets++
    if (new URL(socket.url()).origin !== origin.replace(/^http:/, 'ws:')) report.external++
    await socket.close()
  })
  await context.route(/.*/, async route => {
    const req = route.request()
    const url = new URL(req.url())
    if (url.origin !== origin) {
      report.external++
      return route.abort('blockedbyclient')
    }
    const path = url.pathname
    const method = req.method()
    const read = method === 'GET'
    if (!read && !(method === 'POST' && ['/api/v2/auth/refresh', '/api/v2/search/omni'].includes(path))) {
      report.unexpectedWrites++
      return route.abort('blockedbyclient')
    }
    if (offline) return route.abort('internetdisconnected')
    if (read && req.isNavigationRequest() && path === '/settings') {
      return route.fulfill({ status: 200, contentType: 'text/html', headers: { ...headers, 'Content-Security-Policy': csp }, body: html })
    }
    if (read && /^\/(?:assets\/[\w.-]+|favicon[\w.-]*|build-info\.json)$/.test(path) && !url.search) {
      return route.continue()
    }
    const reply = data => route.fulfill({ status: 200, headers, json: { data } })
    if (method === 'POST' && path === '/api/v2/auth/refresh') {
      report.refresh++
      identity = token(null, { permissions: ['auth.me.view'], features: [], patient_visibility: [] })
      delete identity.status
      return reply(identity)
    }
    // /settings opens the profile editor directly after session restoration.
    if (read && path === '/api/v2/auth/me' && identity) {
      const auth_clock = fixtureClock(Date.now(), identity.access_token)
      return reply({ ...identity.user, auth_security: { ...identity.user.auth_security, auth_clock } })
    }
    if (read && path === '/api/v2/auth/network-access') {
      const n = ++report.checks
      if (n === 2) {
        received.resolve()
        await approval.promise
      }
      if (n < 3) return reply(networkDecision())
      return reply({ ...networkDecision(), classification: 'offsite', mode: 'deny',
        access_allowed: false, read_only: true, reason: 'offsite_denied' })
    }
    if (read && path === '/api/v2/system/deployment-capabilities') return reply({ features: {} })
    if (method === 'POST' && path === '/api/v2/search/omni') {
      report.searches++
      return reply({ groups: [] })
    }
    if (read && path.startsWith('/api/')) {
      report.optionalReads++
      return route.fulfill({ status: 503, headers, json: { error: { code: 'unavailable', message: 'Unavailable' } } })
    }
    report.unexpectedResources++
    return route.abort('blockedbyclient')
  })
  const page = await context.newPage()
  page.on('pageerror', () => { report.errors++ })
  // A public facility hint triggers normal restore. The only authority comes from
  // the unsigned test fixtures returned by the isolated browser context above.
  await page.addInitScript(expected => {
    if (location.origin === expected && window === window.top) {
      localStorage.setItem('hms_v1_auth_user', JSON.stringify({ facilityCode: 'HMS' }))
    }
  }, origin)
  report.stage = 'restore'
  await page.goto(origin + '/settings', { waitUntil: 'domcontentloaded' })
  const workspace = page.locator('main[data-perf-ready="app-shell"]')
  const dialog = page.locator('[role="dialog"] [data-slot="command-input"]')
  const signOut = page.getByRole('button', { name: 'Sign out', exact: true })
  const waitText = text => page.getByText(text, { exact: true }).waitFor({ state: 'visible' })
  await workspace.waitFor({ state: 'visible' })
  await workspace.getByLabel('First name', { exact: true }).waitFor({ state: 'visible' })
  assert.equal(new URL(page.url()).pathname, '/settings')
  assert.equal(report.checks, 1)
  assert.equal(report.refresh, 1)
  report.stage = 'open-dialog'
  await page.keyboard.press('Control+k')
  await dialog.fill(draft)
  assert(await dialog.evaluate(el => !document.getElementById('root').contains(el)))
  assert.equal(await dialog.inputValue(), draft)
  report.portal = true
  async function concealed() {
    await dialog.waitFor({ state: 'detached' })
    assert.equal(await page.locator('[role="dialog"],[data-slot="dialog-overlay"]').count(), 0)
    assert.equal(await workspace.isVisible(), false)
    assert(await workspace.evaluate(el => Boolean(el.closest('[inert][hidden]'))))
    await signOut.click({ trial: true })
    assert(await page.evaluate(() => document.body.style.pointerEvents !== 'none'))
  }
  async function disconnect() {
    offline = true
    await context.setOffline(true)
    await waitText('You’re offline')
    assert.equal(await page.evaluate(() => navigator.onLine), false)
    await concealed()
    assert(await page.getByRole('button', { name: 'Refresh connection', exact: true }).isDisabled())
  }
  report.stage = 'first-outage'
  await disconnect()
  report.offline = true
  report.stage = 'reconnect-held'
  offline = false
  await context.setOffline(false)
  await waitText('Checking network access')
  let timer
  try {
    await Promise.race([received.promise, new Promise((_, reject) => { timer = setTimeout(reject, deadline) })])
  } finally { clearTimeout(timer) }
  assert.equal(await page.evaluate(() => navigator.onLine), true)
  await concealed()
  report.awaitingApproval = true
  report.stage = 'approved'
  approval.resolve()
  await workspace.waitFor({ state: 'visible' })
  await dialog.waitFor({ state: 'visible' })
  assert.equal(await dialog.inputValue(), draft)
  report.restored = true
  report.stage = 'second-outage'
  await disconnect()
  report.stage = 'denied'
  offline = false
  await context.setOffline(false)
  await waitText('Workflow access is blocked on this network')
  await workspace.waitFor({ state: 'detached' })
  await dialog.waitFor({ state: 'detached' })
  await signOut.click({ trial: true })
  report.denied = true
  report.stage = 'audit'
  assert.equal(report.refresh, 1)
  assert.equal(report.checks, 3)
  assert.equal(report.external + report.unexpectedResources + report.unexpectedWrites + report.errors, 0)
  report.stage = 'passed'
}

try {
  try { await probe() } finally {
    approval.resolve()
    try { await context?.close() } finally {
      try { await browser?.close() } finally { await server?.close() }
    }
  }
} catch {
  process.exitCode = 1
}
console.log(JSON.stringify({ ...report, passed: !process.exitCode }))
