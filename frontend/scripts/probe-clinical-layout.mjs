// Production bundle, ephemeral loopback origin, synthetic API responses only.
// Report stage names and counts. Never emit DOM, browser errors or request data.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright'
import { networkDecision, token } from '../src/features/auth/__tests__/fixtures.js'
import { captured, order, result } from '../src/features/laboratory/ordered-definition/__tests__/fixtures.js'
import { startPerfServer } from './perf-server.mjs'

const features = { patients: true, encounters: true, emergency: true, laboratory: true }
// Use clinical and laboratory grants directly for this multi-service clinician.
const permissions = ['system.deployment_capabilities.view',
  'patient.demographics.view', 'encounter.view', 'nursing.task.manage', 'laboratory.order.manage',
  'clinical_documentation.view', 'clinical_documentation.manage']
const sample = () => ({
  id: randomUUID(), patient_id: randomUUID(), visit_id: randomUUID(),
  patient_code: 'TEST-01', patient_display_name: 'Sample One',
})
const metrics = { stage: 'init', step: 'boot', errors: 0, blocked: 0, tabs: 0, tables: 0, logos: 0, splits: 0 }
const patient = { id: randomUUID(), display_name: 'Synthetic sample for split workspace', patient_code: 'TEST-02' }
const chart = '/patients/' + patient.id + '/chronicle'
const routes = new Set(['/encounters', '/patients', '/triage', '/laboratory/catalog',
  '/laboratory/results', '/clinical-notes/templates', chart])

async function installFixtures(context, origin) {
  const encounter = { id: randomUUID(), patient_id: patient.id, status: 'in_progress',
    encounter_type: 'inpatient', started_at: new Date().toISOString(), admission_id: randomUUID() }
  const admission = { admission_id: encounter.admission_id, patient_id: patient.id,
    encounter_id: encounter.id, status: 'admitted' }
  const timeline = { data: [], page: { has_next: false, limit: 20, next_cursor: null } }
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
      localStorage.setItem('hms_v1_theme', 'system')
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
    const inChart = new URL(request.frame().url()).pathname === chart
    const enabled = inChart ? { ...features, nursing: true } : features
    if (refresh) {
      const identity = token(null, { permissions, features: Object.keys(enabled),
        role: inChart ? 'nurse' : 'doctor', patient_visibility: ['demographics', 'clinical_summary', 'full_clinical'] })
      delete identity.status
      return reply(identity)
    }
    if (path === '/api/v2/auth/network-access') return reply(networkDecision())
    if (path === '/api/v2/system/deployment-capabilities') return reply({ features: enabled })
    if (path === '/api/v2' + chart) return reply({
      patient, active_context: { encounter, admission }, encounters: [encounter], timeline,
      permissions: { can_view_full_clinical: true, can_record_vitals: true, can_add_note: true },
      summaries: { vitals: [], labs: [], allergies: [], medications: [], problems: [] },
    })
    if (path === '/api/v2' + chart + '/timeline') return reply(timeline.data, timeline.page)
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
    if (path === '/api/v2/laboratory/orders/' + results[0].order_id) {
      const row = results[0]
      const detail = order(row.ordered_definition)
      detail.order_tests[0].result = {
        id: row.id, value: row.value, unit: row.unit, status: row.status, verified_at: row.verified_at,
      }
      return reply({ ...detail, id: row.order_id, patient_id: row.patient_id, patient_code: row.patient_code,
        specimens: detail.specimens.map(specimen => ({ ...specimen, order_id: row.order_id, patient_id: row.patient_id, patient_code: row.patient_code })),
        patient_context: { patient_name: row.patient_display_name, date_of_birth: '1980-01-01', sex: 'female',
          ward_name: null, bed_number: null, clinic_name: 'Sample clinic', ordering_clinician: null,
          prior_results: [{ test_id: row.test_id, value: '11', unit: 'sample-unit', verified_at: '2026-04-01T09:00:00Z' }] } })
    }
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

// Inspect only the public SVG artwork in memory. This verifies that the
// referenced paths actually paint in the selected theme, including <use>.
async function checkLogo(page, selector, scheme) {
  const svg = page.locator(selector)
  await svg.waitFor()
  const bytes = await svg.screenshot()
  const colors = scheme === 'dark' ? [0x44b59e, 0x8de3ce, 0xedf3f0] : [0x0d5c57, 0x19877b, 0x132b29]
  const painted = await page.evaluate(async ({ png, colors }) => {
    const image = await createImageBitmap(new Blob([new Uint8Array(png)], { type: 'image/png' }))
    const drawing = new OffscreenCanvas(image.width, image.height).getContext('2d')
    drawing.drawImage(image, 0, 0)
    const { data } = drawing.getImageData(0, 0, image.width, image.height)
    image.close()
    const pixels = new Set()
    for (let n = 0; n < data.length; n += 4) pixels.add(data[n] * 65536 + data[n + 1] * 256 + data[n + 2])
    return colors.map(color => pixels.has(color))
  }, { png: [...bytes], colors })
  assert.deepEqual(painted, [true, true, true])
  metrics.logos++
}

async function checkBranding(page, origin, colorScheme) {
  metrics.stage = 'branding-' + colorScheme
  metrics.step = 'boot'
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.emulateMedia({ colorScheme })
  // Exercise the real boot fallback without the application entry. Reload
  // with the production JavaScript to inspect the authenticated header.
  const entry = /\/assets\/index-[\w-]+\.js$/
  await page.route(entry, route => route.abort())
  try {
    await page.goto(origin + '/encounters')
    await checkLogo(page, '.hms-boot .ossal-logo', colorScheme)
  } finally {
    await page.unroute(entry)
  }
  metrics.step = 'authenticated-shell'
  await page.reload()
  await page.getByRole('tab', { name: 'All Encounters', selected: true }).waitFor()
  await checkLogo(page, 'html.' + colorScheme + ' header svg.ossal-logo:visible', colorScheme)
}

async function checkResize(page, panel, field, width) {
  const handle = panel.getByRole('separator', { name: 'Resize panel' })
  if (width < 768) {
    assert.equal(await handle.isVisible(), false)
    return
  }
  metrics.step = 'resize-panel'
  await field.focus()
  const initial = await panel.boundingBox()
  const grip = await handle.boundingBox()
  const y = grip.y + grip.height / 2
  await page.mouse.move(grip.x + 4, y)
  await page.mouse.down()
  try {
    await page.mouse.move(grip.x - 36, y, { steps: 4 })
  } finally {
    await page.mouse.up()
  }
  // Check the actual rendered boxes after the browser applies the width.
  const waitForWidth = expected => page.waitForFunction(({ selector, expected }) =>
    Math.abs(document.querySelector(selector).getBoundingClientRect().width - expected) < 1,
  { selector: '[data-slide-over]', expected })
  await waitForWidth(initial.width + 40)
  const record = await page.locator('.chronicle-record').boundingBox()
  assert(Math.abs(record.x + record.width - (await panel.boundingBox()).x) <= 1)
  assert(await field.evaluate(node => document.activeElement === node))
  await handle.press('ArrowRight')
  await waitForWidth(initial.width + 24)
  await handle.press('Enter')
  await waitForWidth(initial.width)
  await field.focus()
}

async function checkSplit(page, origin, width) {
  metrics.stage = 'chronicle-' + width
  metrics.step = 'open-vitals'
  await page.setViewportSize({ width, height: width < 768 ? 700 : 800 })
  await page.goto(origin + chart)
  const identity = page.locator('[data-perf-ready="patient-chronicle"]')
  const opener = identity.getByRole('button', { name: 'Record Vitals', exact: true })
  await opener.click()
  const panel = page.locator('[data-chronicle-split]')
  const field = panel.getByLabel('Temperature', { exact: true })
  const submit = panel.getByRole('button', { name: 'Record Vitals', exact: true })
  const search = page.getByRole('searchbox', { name: 'Search timeline' })
  metrics.step = 'vitals-form'
  await field.fill('36.7')
  await page.evaluate(() => document.fonts.ready)
  metrics.step = 'chronicle-panel-bounds'
  const [navigation, sheet, panelBox] = await Promise.all([
    page.locator('.hms-workspace-shell > header').boundingBox(),
    page.locator('.hms-workspace-sheet').boundingBox(),
    panel.boundingBox(),
  ])
  assert(panelBox.y >= Math.max(navigation.y + navigation.height, sheet.y))
  assert(panelBox.x + panelBox.width <= sheet.x + sheet.width + 1)
  assert(panelBox.y + panelBox.height <= page.viewportSize().height + 1)
  if (width < 768) {
    const switchBox = await page.locator('.chronicle-panel-switch').boundingBox()
    assert(switchBox.y >= navigation.y + navigation.height)
    assert(panelBox.y >= switchBox.y + switchBox.height)
  }
  await checkResize(page, panel, field, width)
  // Hit-test without ever dispatching a clinical write.
  await submit.click({ trial: true })
  await unobscured(submit)
  if (width < 768) {
    metrics.step = 'show-chart'
    await page.getByRole('button', { name: 'View chart', exact: true }).click()
    await panel.waitFor({ state: 'hidden' })
  }
  metrics.step = 'timeline-search'
  await search.click()
  await search.fill('sample')
  await unobscured(search)
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  if (width < 768) {
    metrics.step = 'return-to-panel'
    await page.getByRole('button', { name: 'Return to panel', exact: true }).click()
  } else {
    metrics.step = 'adjacent-panes'
    const chartBox = await search.boundingBox()
    assert(chartBox.x + chartBox.width <= panelBox.x + 1)
    assert(panelBox.width >= width * 0.4 && panelBox.x + panelBox.width <= width + 1)
    assert(await page.evaluate(() => getComputedStyle(document.body).overflowY !== 'hidden'))
  }
  metrics.step = 'preserved-draft'
  await field.waitFor()
  assert.equal(await field.inputValue(), '36.7')
  assert(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1))
  await panel.getByRole('button', { name: 'Cancel', exact: true }).click()
  await panel.waitFor({ state: 'hidden' })
  await search.waitFor()
  metrics.step = 'opener-focus'
  await opener.and(page.locator(':focus')).waitFor()
  assert.equal(await search.inputValue(), 'sample')
  metrics.step = 'note-focus-ring'
  await identity.getByRole('button', { name: 'Add Note', exact: true }).click()
  const draft = page.locator('[data-chronicle-draft]')
  const title = draft.getByLabel('Note title', { exact: true })
  await title.focus()
  await checkResize(page, draft, title, width)
  assert((await draft.boundingBox()).y >= navigation.y + navigation.height)
  // The outside focus ring needs two pixels of offset and two of stroke.
  assert(await title.evaluate(input => {
    const box = input.getBoundingClientRect()
    for (let node = input.parentElement; node; node = node.parentElement) {
      if (getComputedStyle(node).overflowX === 'visible') continue
      const left = node.getBoundingClientRect().left + node.clientLeft
      if (box.left - left < 4 || left + node.clientWidth - box.right < 4) return false
    }
    return true
  }))
  await draft.getByRole('button', { name: 'Close note workspace' }).click()
  await draft.waitFor({ state: 'hidden' })
  metrics.splits++
}

async function checkQueues(page, origin) {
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
  const nav = drawer.getByRole('navigation', { name: 'Main navigation' })
  await nav.getByRole('link', { name: 'My Work', exact: true }).waitFor()
  await nav.getByRole('link', { name: 'Patients', exact: true }).waitFor()
  await nav.getByRole('link', { name: 'Settings', exact: true }).waitFor()
  assert.equal(await nav.getByRole('button').count(), 0)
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
  metrics.step = 'selected-order-delta'
  await page.getByText('11 sample-unit', { exact: true }).waitFor()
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
}

async function run(page, origin) {
  if (!process.argv.includes('--chronicle-only')) await checkQueues(page, origin)
  for (const scheme of ['dark', 'light']) await checkBranding(page, origin, scheme)
  for (const width of [1280, 820, 768, 390, 320]) await checkSplit(page, origin, width)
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
