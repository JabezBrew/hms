// Production bundle, ephemeral loopback origin, synthetic API responses only.
// Report stage names and counts. Never emit DOM, browser errors or request data.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright'
import { networkDecision, token } from '../src/features/auth/__tests__/fixtures.js'
import { captured, result } from '../src/features/laboratory/ordered-definition/__tests__/fixtures.js'
import { startPerfServer } from './perf-server.mjs'

const features = { patients: true, encounters: true, emergency: true, laboratory: true }
// Include the synthetic admin role signal for the catalog route. A nursing-only
// account can access triage but cannot open that catalog.
const permissions = ['admin.authority.manage', 'system.deployment_capabilities.view',
  'patient.demographics.view', 'encounter.view', 'nursing.task.manage', 'laboratory.order.manage',
  'clinical_documentation.view']
const sample = () => ({
  id: randomUUID(), patient_id: randomUUID(), visit_id: randomUUID(),
  patient_code: 'TEST-01', patient_display_name: 'Sample One',
})
const metrics = { stage: 'init', step: 'boot', errors: 0, blocked: 0, tabs: 0, tables: 0 }
const routes = new Set(['/encounters', '/patients', '/triage', '/laboratory/catalog',
  '/laboratory/results', '/clinical-notes/templates'])

async function installFixtures(context, origin) {
  const results = Array.from({ length: 100 }, (_, i) => ({
    ...result(captured({ name: 'Synthetic assay ' + i })), ...sample(), order_id: randomUUID(),
    status: 'verified', verified_at: '2026-05-01T10:00:00Z',
    verification_eligibility: 'already_verified', order_verification_eligibility: 'no_pending_results',
  }))
  const shell = await fetch(origin + '/index.html', { redirect: 'error' })
  assert.equal(shell.status, 200)
  const html = await shell.text()
  const headers = { 'Cache-Control': 'private, no-store' }
  const csp = shell.headers.get('content-security-policy')
  assert(csp)
  await context.addInitScript(expected => {
    if (location.origin === expected && window === top) {
      localStorage.setItem('hms_v1_auth_user', JSON.stringify({ facilityCode: 'HMS' }))
    }
  }, origin)
  await context.routeWebSocket(/.*/, socket => socket.close())
  await context.route(/.*/, async route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const refresh = request.method() === 'POST' && path === '/api/v2/auth/refresh'
    if (url.origin !== origin || (!refresh && request.method() !== 'GET')) {
      metrics.blocked++
      return route.abort('blockedbyclient')
    }
    if (request.isNavigationRequest() && routes.has(path)) {
      return route.fulfill({ headers: { ...headers, 'Content-Security-Policy': csp }, contentType: 'text/html', body: html })
    }
    if (/^\/(?:assets\/[\w.-]+|favicon[\w.-]*|build-info\.json)$/.test(path)) return route.continue()
    const reply = (data, page) => route.fulfill({ headers, json: { data, page } })
    const list = item => reply([item], { limit: 20, next_cursor: null, has_next: false })
    if (refresh) {
      const identity = token(null, { permissions, features: Object.keys(features) })
      delete identity.status
      return reply(identity)
    }
    if (path === '/api/v2/auth/network-access') return reply(networkDecision())
    if (path === '/api/v2/system/deployment-capabilities') return reply({ features })
    if (path === '/api/v2/encounters') {
      const type = url.searchParams.get('encounter_type') || 'emergency'
      return list({ ...sample(), encounter_type: type, status: 'in_progress', started_at: new Date().toISOString() })
    }
    if (path === '/api/v2/patients') {
      return list({ id: randomUUID(), display_name: 'Sample One', patient_code: 'TEST-01',
        record_status: 'registered', created_at: new Date().toISOString() })
    }
    if (path === '/api/v2/triage') {
      return list({ ...sample(), status: 'waiting', acuity: 'urgent', created_at: new Date().toISOString() })
    }
    if (path === '/api/v2/laboratory/test-catalog') return list({ id: randomUUID(), name: 'Sample test', code: 'TEST', is_active: true })
    if (path === '/api/v2/laboratory/panels') return list({ id: randomUUID(), name: 'Sample panel', code: 'PANEL', is_active: true })
    if (path === '/api/v2/laboratory/results') {
      const critical = url.searchParams.get('critical_only') === 'true'
      return reply(critical ? [{ ...results[0], is_critical: true }] : results,
        { limit: 100, next_cursor: null, has_next: false })
    }
    if (path === '/api/v2/clinical/note-templates') return reply([], { limit: 25, next_cursor: null, has_next: false })
    return route.fulfill({ status: 503, headers, json: { error: { code: 'unavailable' } } })
  })
}

async function selectNext(page, from, to) {
  metrics.step = 'focus-tab'
  const tab = name => page.getByRole('tab', { name, exact: true })
  await tab(from).focus()
  await page.keyboard.press('ArrowRight')
  // Automatic activation can load the critical count before the focus check.
  await tab(to).and(page.locator(':focus')).waitFor()
  metrics.step = 'activate-tab'
  await page.keyboard.press('Enter')
  await page.getByRole('tab', { name: to, selected: true, exact: true }).waitFor()
  metrics.step = 'tab-content'
  metrics.tabs++
}

// A Playwright visibility assertion alone also passes for an offscreen cell.
// Hit-test each line of wrapped links. A bounding box includes empty space
// beyond the last word of an inline link, which isn't part of its hit area.
async function unobscured(target) {
  const boxes = await target.evaluate(node => Array.from(node.getClientRects(), rect => ({
    x: Math.round(rect.x), y: Math.round(rect.y),
    width: Math.round(rect.width), height: Math.round(rect.height),
    hits: [0.1, 0.5, 0.9].map(fraction => {
      const hit = document.elementFromPoint(rect.left + rect.width * fraction, rect.top + rect.height / 2)
      return node.contains(hit)
    }),
  })))
  if (!boxes.length || boxes.some(box => !box.width || !box.height || !box.hits.every(Boolean))) {
    metrics.boxes = boxes
    assert.fail('Target not fully reachable')
  }
}

async function checkTable(page, endTarget) {
  metrics.step = 'identity'
  const container = page.locator('[data-sticky-column="1"]')
  const identity = container.getByText('Sample One', { exact: true })
  await identity.waitFor()
  await page.evaluate(() => document.fonts.ready)
  metrics.step = 'overflow-control'
  await page.locator('[data-sticky-column="1"][data-overflow="end"]').waitFor()
  await container.evaluate(node => node.scrollIntoView({ block: 'center', behavior: 'instant' }))
  await container.evaluate(node => Promise.all(node.getAnimations({ subtree: true })
    .filter(animation => animation.effect.getComputedTiming().iterations !== Infinity)
    .map(animation => animation.finished.catch(() => {}))))
  const start = await identity.boundingBox()
  const next = container.getByRole('button', { name: 'Scroll to later columns' })
  await next.focus()
  await page.keyboard.press('Enter')
  await page.locator('[data-sticky-column="1"]:is([data-overflow="both"],[data-overflow="start"])').waitFor()
  await container.evaluate(node => { node.scrollLeft = node.scrollWidth })
  await page.locator('[data-sticky-column="1"][data-overflow="start"]').waitFor()
  metrics.step = 'pinned-position'
  assert(await container.evaluate(node => node.scrollLeft > 0 && node.scrollWidth - node.clientWidth - node.scrollLeft < 2))
  metrics.identityShift = Math.abs((await identity.boundingBox()).x - start.x)
  assert(metrics.identityShift < 2)
  metrics.step = 'identity-hit-test'
  await unobscured(identity)
  metrics.step = 'last-column-hit-test'
  await unobscured(endTarget)
  metrics.tables++
}

async function run(page, origin) {
  metrics.stage = 'encounter-shell'
  await page.goto(origin + '/encounters')
  await page.getByRole('tab', { name: 'All Encounters', selected: true }).waitFor()
  metrics.step = 'drawer-breakpoint'
  await page.locator('[data-slot="sidebar-gap"]').first().waitFor({ state: 'detached' })
  metrics.step = 'drawer-trigger'
  await page.locator('[data-sidebar="trigger"]').click()
  metrics.step = 'drawer-open'
  const drawer = page.getByRole('dialog', { name: 'Navigation' })
  await drawer.waitFor()
  metrics.step = 'drawer-focus'
  await drawer.getByRole('button', { name: 'Close', exact: true }).focus()
  await drawer.evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)))
  metrics.step = 'drawer-close'
  await page.keyboard.press('Escape')
  await drawer.waitFor({ state: 'hidden' })
  metrics.stage = 'encounter-keyboard'
  await selectNext(page, 'All Encounters', 'Outpatient')
  await page.getByRole('cell', { name: 'Outpatient' }).waitFor()
  await page.setViewportSize({ width: 650, height: 526 })
  metrics.stage = 'encounter-identity'
  // The V2 table fits at 650px now that it omits fields absent from the
  // projection. Check both ends here, then exercise sticky scrolling at 480px.
  const lastHeader = page.getByRole('columnheader', { name: 'Start time' })
  await lastHeader.scrollIntoViewIfNeeded()
  await unobscured(lastHeader)
  await unobscured(page.getByText('Sample One', { exact: true }))
  await page.setViewportSize({ width: 480, height: 526 })
  await checkTable(page, lastHeader)
  metrics.stage = 'directory-identity'
  await page.setViewportSize({ width: 650, height: 526 })
  await page.goto(origin + '/patients')
  await checkTable(page, page.getByRole('button', { name: /^Sort by Record Status/i }))
  metrics.stage = 'triage-identity-and-action'
  await page.setViewportSize({ width: 480, height: 526 })
  await page.goto(origin + '/triage')
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true })
  await checkTable(page, cancel)
  await cancel.click({ trial: true })
  metrics.stage = 'catalog-keyboard'
  await page.goto(origin + '/laboratory/catalog')
  await page.getByText('Sample test', { exact: true }).waitFor()
  await selectNext(page, 'Tests', 'Panels')
  await page.getByText('Sample panel', { exact: true }).waitFor()
  await page.getByText('Sample test', { exact: true }).waitFor({ state: 'hidden' })
  metrics.stage = 'results-detail'
  await page.setViewportSize({ width: 650, height: 526 })
  await page.goto(origin + '/laboratory/results')
  const details = page.getByRole('button', { name: 'Details', exact: true }).first()
  await details.click()
  metrics.step = 'inline-expansion'
  await page.getByText('Synthetic assay 0', { exact: true }).first().waitFor()
  const expanded = page.getByRole('button', { name: 'Hide', exact: true }).first()
  assert(await expanded.evaluate(button => button.closest('[role=row]').nextElementSibling?.textContent.includes('Synthetic assay 0')))
  await expanded.click()
  metrics.stage = 'results-keyboard'
  await selectNext(page, 'All Results', /^Critical \/ Needs Review(?:\s*1)?$/)
  await page.getByText('1 critical', { exact: true }).waitFor()
  metrics.stage = 'template-catalog'
  await page.goto(origin + '/clinical-notes/templates')
  await page.getByRole('heading', { name: 'Clinical note templates' }).waitFor()
  await page.getByText('No templates match this page and search.').waitFor()
  metrics.stage = 'audit'
  assert.equal(metrics.errors + metrics.blocked, 0)
  metrics.step = 'done'
  metrics.stage = 'passed'
}

let server, browser, context
try {
  server = await startPerfServer()
  browser = await chromium.launch({ headless: true })
  context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce', viewport: { width: 820, height: 526 } })
  context.setDefaultTimeout(10_000)
  await installFixtures(context, server.origin)
  const page = await context.newPage()
  page.on('pageerror', () => { metrics.errors++ })
  await run(page, server.origin)
} catch (error) {
  metrics.timeout = error.name === 'TimeoutError'
  const active = context?.pages()[0]
  if (active && !active.isClosed()) {
    metrics.layout = await active.evaluate(() => ({
      sidebar: !!document.querySelector('[data-slot="sidebar-gap"]'),
      compact: matchMedia('(width < 64rem)').matches,
      trigger: document.querySelector('[data-sidebar="trigger"]')?.getAttribute('aria-expanded'),
      dialogs: document.querySelectorAll('[role="dialog"]').length,
      tables: document.querySelectorAll('[data-sticky-column]').length,
    })).catch(() => null)
  }
  process.exitCode = 1
} finally {
  try { await context?.close() } finally {
    try { await browser?.close() } finally { await server?.close() }
  }
}
console.log(JSON.stringify({ ...metrics, passed: !process.exitCode }))
