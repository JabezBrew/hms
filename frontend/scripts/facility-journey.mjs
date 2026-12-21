// Run from frontend/ via the isolated facility runner and macOS browser guard.
// Never emit Playwright error text, page content, user data, URLs or traces.
import { lstat, readFile } from 'node:fs/promises'
import { chromium, expect } from '@playwright/test'
import { startJourneyServer } from './facility-journey-server.mjs'

const env = process.env
const profile = env.HMS_E2E_PROFILE
const hospital = profile === 'hospital'
let phase = 'preflight'
const failures = []
const pageErrors = []
let serverErrors = 0
const knownFailures = new Set([
  'patient_identity_lookup_failed', 'patient_identity_lookup_stale', 'patient_access_denied',
  'patient_identity_lookup_not_found', 'patient_registration_failed', 'duplicate_review_required',
  'patient_current_contexts_failed', 'admission_case_activate_failed', 'admission_case_load_failed',
  'inpatient_intake_failed', 'outpatient_intake_failed', 'visit_load_failed', 'permission_denied',
  'permission_assignment_create_failed', 'permission_assignment_create_write_unconfirmed',
  'feature_entitlement_update_failed', 'reauthentication_required', 'invalid_factor_request',
  'unauthorized', 'forbidden', 'invalid_login_request', 'invalid_identity_lookup',
])

function observe(page) {
  // Keep only fixed categories, never the error, stack, request, body or URL.
  page.on('pageerror', error => {
    const kind = ['TypeError', 'ReferenceError', 'SyntaxError', 'AbortError'].includes(error.name) ? error.name : 'other'
    pageErrors.push({ phase, kind })
  })
  page.on('response', response => {
    const status = response.status()
    if (status >= 500) serverErrors += 1
    if (status < 400 || failures.length >= 10) return
    const failure = { phase, status, code: 'other' }
    failures.push(failure)
    if (new URL(response.url()).pathname.startsWith('/api/v2/')) {
      response.json().then(body => {
        if (knownFailures.has(body?.error?.code)) failure.code = body.error.code
      }).catch(() => {})
    }
  })
}

function step(name) {
  phase = name
  console.log(profile, phase)
}

function check(condition) {
  if (!condition) throw new Error('Journey check failed')
}

function port(value) {
  const result = Number(value)
  check(Number.isInteger(result) && result >= 1024 && result <= 65535)
  return result
}

function button(scope, name) {
  return scope.getByRole('button', { name, exact: true })
}

async function exchange(page, method, path, action) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === method && r.url() === new URL('/api/v2' + path, page.url()).href),
    action(),
  ])
  if (['/auth/login', '/auth/setup/start', '/auth/password-reset/request'].includes(path)) {
    const request = response.request()
    const fields = Object.keys(request.postDataJSON()).sort().join(',')
    check(fields === (path === '/auth/password-reset/request' ? 'email' : 'email,password'))
    check(!request.headers()['x-facility-code'])
  }
  const body = await response.json()
  if (!response.ok()) {
    const code = knownFailures.has(body?.error?.code) ? body.error.code : 'other'
    console.error('Expected exchange failed', { phase, status: response.status(), code })
    throw new Error('Exchange failed')
  }
  return body.data
}

async function signIn(page, bootstrap) {
  if (bootstrap) {
    const session = await page.context().newCDPSession(page)
    await session.send('WebAuthn.enable')
    await session.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
        hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
      },
    })
  }
  step('password recovery without a facility code')
  await page.goto('/login')
  const facility = env.HMS_E2E_FACILITY_CODE
  check(facility && facility !== 'HMS')
  await page.getByRole('link', { name: 'Forgot password?' }).click()
  await page.getByLabel('Email', { exact: true }).fill('unregistered@example.invalid')
  const reset = await exchange(page, 'POST', '/auth/password-reset/request', () => button(page, 'Send reset link').click())
  check(reset.accepted)
  await expect(page.getByText('Check your email', { exact: true })).toBeVisible()
  step('password and automatic facility identification')
  await page.goto('/login')
  await page.locator('#email').fill(env.E2E_ADMIN_EMAIL)
  await expect(page.locator('#facility-code, input[autocomplete="organization"]')).toHaveCount(0)
  await page.locator('#password').fill(env.E2E_ADMIN_PASSWORD)
  let login = await exchange(page, 'POST', '/auth/login', () => button(page, 'Sign In').click())
  if (bootstrap) {
    check(login.status === 'setup_required')
    step('passkey enrollment')
    await page.locator('#bootstrap-token').fill(bootstrap)
    const enrolled = await exchange(page, 'POST', '/auth/login/setup/verify', () => button(page, 'Register a passkey').click())
    check(enrolled.status === 'factor_required')
    step('passkey sign-in')
    login = await exchange(page, 'POST', '/auth/login/passkey/verify', () => button(page, 'Use an existing passkey').click())
  }
  check(login.status === 'authenticated' && login.user.active_profile === profile && login.user.facility_code === facility)
  await page.waitForURL(url => url.pathname === '/dashboards/admin')
  await expect(page.getByRole('heading', { name: 'Admin Dashboard', exact: true })).toBeVisible()
}

async function verifyServices(page) {
  step('facility services')
  await button(page.getByRole('main'), 'Settings').click()
  await page.waitForURL(url => url.pathname === '/settings/feature-entitlements')
  const emergency = page.getByRole('switch', { name: 'Emergency care', exact: true })
  const inpatient = page.getByRole('switch', { name: 'Inpatient care', exact: true })
  // The separate care-team policy has its own switch outside the service list.
  await expect(page.locator('[id^="service-"][role="switch"]')).toHaveCount(7)
  await expect(page.getByRole('button', { name: /^(facility:|switch facility|choose facility)/i })).toHaveCount(0)
  await expect(emergency).toBeChecked({ checked: hospital })
  for (const enabled of [!hospital, hospital]) {
    step(enabled ? 'enable emergency' : 'disable emergency')
    await expect(inpatient).toBeChecked({ checked: hospital })
    await emergency.click()
    const confirmation = button(page.getByRole('alertdialog'), enabled ? 'Turn on' : 'Turn off')
    await exchange(page, 'PATCH', '/admin/features/emergency', () => confirmation.click())
    await expect(emergency).toBeChecked({ checked: enabled })
    await page.reload()
    await expect(emergency).toBeChecked({ checked: enabled })
    await expect(page.getByRole('button', { name: /^facility:/i })).toHaveCount(0)
    await expect(inpatient).toBeChecked({ checked: hospital })
  }
}

async function lookup(page) {
  return exchange(page, 'POST', '/patients/identity/lookup', () => button(page, 'Check for Existing Patient').click())
}

async function register(page) {
  step('new record duplicate check')
  await page.goto('/patients/find-or-register')
  await page.locator('#first-name').fill('Synthetic')
  await page.locator('#last-name').fill('Registration')
  await page.locator('#date-of-birth').fill('1995-02-13')
  await page.locator('#sex').click()
  await page.getByRole('option', { name: 'Female', exact: true }).click()
  const result = await lookup(page)
  check(result.candidates.length === 0)
  step('new patient registration')
  const created = await exchange(page, 'POST', '/patients', () => button(page, 'Continue New Registration').click())
  check(created.id && created.patient_code)
  await page.waitForURL(url => url.pathname === '/patients/' + created.id + '/profile')
  await expect(page.getByText(created.patient_code, { exact: false }).first()).toBeVisible()
}

async function intake(page) {
  step('assigned patient and care areas')
  const work = await exchange(page, 'GET', '/care-areas/my-work', () => page.goto('/my-work'))
  // Registration by itself is not authority to read a chart.
  const patient = work.patient_context.recent_patients.find(item => item.context_kind === 'assigned' && item.record_status === 'registered')
  check(patient?.id && patient.patient_code && patient.display_name)
  await expect(page.getByRole('heading', { name: 'My Work', exact: true })).toBeVisible()
  check(new URL(page.url()).pathname === '/my-work')
  const areas = page.getByRole('tablist', { name: 'Care areas', exact: true })
  const area = name => areas.getByRole('tab', { name, exact: true })
  // A clinic with a single permitted queue opens it without a redundant tab.
  await expect(areas).toHaveCount(hospital ? 1 : 0)
  await expect(page.getByRole('combobox', { name: 'Clinic', exact: true })).toBeVisible()
  if (hospital) {
    await expect(page.getByRole('tabpanel', { name: 'Outpatient' })).toBeVisible()
    await expect(area('Outpatient')).toHaveAttribute('aria-selected', 'true')
    await expect(area('Inpatient')).toBeVisible()
    await expect(area('Emergency')).toBeVisible()
  }
  const intent = hospital ? 'inpatient' : 'outpatient'
  step(intent + ' entry')
  if (hospital) {
    await area('Inpatient').click()
    await page.waitForURL(url => url.pathname === '/my-work' && url.searchParams.get('tab') === intent)
    await expect(area('Inpatient')).toHaveAttribute('aria-selected', 'true')
    await page.getByRole('tabpanel', { name: 'Inpatient' }).getByRole('link', { name: /^Find or register\b/ }).first().click()
  } else {
    await page.getByRole('main').getByRole('link', { name: 'Register / Walk-In', exact: true }).click()
  }
  await page.waitForURL(url => url.pathname === '/patients/find-or-register' && url.searchParams.get('intent') === intent)
  const destination = new URL(page.url()).searchParams.get(hospital ? 'ward_id' : 'clinic_id')
  check(destination)
  step('existing patient match')
  await page.locator('#patient-code').fill(patient.patient_code)
  const match = await lookup(page)
  step('match identity confirmation')
  check(match.candidates.length === 1 && match.candidates[0].patient_id === patient.id)
  step(intent + ' intake')
  const result = await exchange(page, 'POST', '/care-areas/' + intent + '/intake', () => button(page, 'Use Existing Record').click())
  check(result.patient_id === patient.id)
  if (hospital) {
    check(result.admission_case.ward_id === destination && result.admission_case.patient_id === patient.id)
    check(result.admission_case.status === 'ready_for_activation')
    await openFromWard(page, patient, result.admission_case)
  } else {
    check(result.visit.clinic_id === destination && result.visit.patient_id === patient.id)
    check(result.visit.status === 'waiting')
    step('waiting room')
    await page.waitForURL(url => url.pathname === '/clinics/' + destination + '/waiting-room')
    await expect(page.getByRole('link', { name: 'Register / Walk-In', exact: true }))
      .toHaveAttribute('href', '/patients/find-or-register?intent=outpatient&clinic_id=' + encodeURIComponent(destination))
    const called = await exchange(page, 'POST', '/visits/' + result.visit.id + '/call', () => button(page, 'Room Patient').click())
    check(called.status === 'called' && called.patient_id === patient.id)
    await expect(button(page, 'Start Consultation')).toBeVisible()
    await page.getByRole('button').filter({ hasText: patient.display_name }).first().click()
  }
  step('patient chronicle')
  const chart = '/patients/' + patient.id + '/chronicle'
  const heading = page.getByRole('heading', { name: patient.display_name, exact: true })
  await page.waitForURL(url => url.pathname === chart)
  await expect(heading).toBeVisible()
  step('chronicle after session refresh')
  const [refreshed, persisted] = await Promise.all([
    page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/v2/auth/refresh'),
    exchange(page, 'GET', chart, () => page.reload()),
  ])
  check(refreshed.ok() && !refreshed.request().headers()['x-facility-code'])
  const session = (await refreshed.json()).data
  check(session.user.facility_code === env.HMS_E2E_FACILITY_CODE && session.user.active_profile === profile)
  check(persisted.patient.id === patient.id)
  await expect(heading).toBeVisible()
  await expect(page.getByText(patient.patient_code, { exact: false }).first()).toBeVisible()
  if (!hospital) {
    step('start consultation')
    await page.goto('/clinics/' + destination + '/waiting-room')
    const visit = await exchange(page, 'POST', '/visits/' + result.visit.id + '/start-consultation',
      () => button(page, 'Start Consultation').click())
    check(visit.status === 'in_consultation' && visit.patient_id === patient.id)
    await expect(button(page, 'Start Consultation')).toHaveCount(0)
  }
}

async function openFromWard(page, patient, admission) {
  step('admission queue')
  await page.waitForURL(url => url.pathname === '/ward-board')
  await page.goto('/admissions/requests')
  await button(page, 'Open Case for ' + patient.display_name + ' ' + patient.patient_code).click()
  await page.waitForURL(url => url.pathname === '/admissions/cases/' + admission.id)
  step('admission activation')
  const stay = await exchange(page, 'POST', '/admissions/cases/' + admission.id + '/activate',
    () => button(page, 'Activate Admission').click())
  check(stay.status === 'admitted' && stay.patient_id === patient.id && stay.ward_id === admission.ward_id && stay.bed_id)
  await expect(button(page, 'Active Stay')).toBeVisible()
  step('ward board')
  await page.goto('/wards/' + admission.ward_id + '/board')
  await page.getByRole('link', { name: 'Open Chronicle for ' + patient.display_name, exact: true }).click()
}

async function addWard(page) {
  step('ward setup')
  await page.goto('/settings/feature-entitlements')
  await page.getByRole('link', { name: 'Add a ward', exact: true }).click()
  await page.getByLabel('Ward name', { exact: true }).fill('Synthetic ward')
  await page.getByLabel('Ward code', { exact: true }).fill('SYN-WARD')
  const ward = await exchange(page, 'POST', '/wards', () => button(page, 'Create ward').click())
  check(ward.id && ward.active_bed_count === 0)
  step('bed setup')
  await page.getByLabel('Bed code', { exact: true }).fill('SYN-01')
  const bed = await exchange(page, 'POST', '/wards/' + ward.id + '/beds', () => button(page, 'Add bed').click())
  check(bed.ward_id === ward.id && bed.status === 'available')
  await expect(page.getByText('Bed SYN-01 added to Synthetic ward.')).toBeVisible()
  await page.getByRole('link', { name: 'Done', exact: true }).click()
  await page.waitForURL(url => url.pathname === '/wards/' + ward.id)
  return ward
}

async function assignWard(page, member, ward) {
  step('ward staffing')
  await button(page, 'Assign ward').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Practitioner', { exact: true }).selectOption(member.practitioner_profile.id)
  await dialog.getByLabel('Ward', { exact: true }).selectOption(ward.id)
  await dialog.getByLabel('Ward role', { exact: true }).selectOption('staff_nurse')
  await button(dialog, 'Review assignment').click()
  const saved = await exchange(page, 'POST', '/wards/staff-assignments',
    () => button(dialog, 'Confirm assignment').click())
  check(saved.ward_id === ward.id && saved.user_id === member.user_id
    && saved.practitioner_id === member.practitioner_profile.id && saved.role_code === 'staff_nurse')
  await expect(dialog.getByRole('heading', { name: 'Ward assigned' })).toBeVisible()
  await button(dialog, 'Done').click()
}

async function createPractitioner(page) {
  // HMS_ENV=test delivers invitations only to the in-memory setup sink.
  step('staff identity')
  await page.goto('/staff/create')
  await page.locator('[name="first_name"]').fill('Synthetic')
  await page.locator('[name="last_name"]').fill('Practitioner')
  await page.locator('[name="email"]').fill('journey-staff@example.invalid')
  await page.getByRole('combobox', { name: /Staff Profile/i }).click()
  await page.getByRole('option', { name: 'Nurse', exact: true }).click()
  await button(page, 'Next').click()
  step('staff employment')
  await page.getByRole('combobox', { name: /Department/i }).click()
  await page.getByRole('option', { name: 'Outpatient Department', exact: true }).click()
  await page.locator('[name="position"]').fill('Staff Nurse')
  await page.getByRole('button', { name: /Hire Date/i }).click()
  await page.getByRole('grid').locator('button:enabled').first().click()
  await button(page, 'Next').click()
  step('practitioner registration')
  await page.locator('[name="license_number"]').fill('SYN-PRACTITIONER-1')
  await page.locator('[name="specialization"]').fill('General')
  await page.locator('[name="qualification"]').fill('Synthetic')
  await button(page, 'Next').click()
  const member = await exchange(page, 'POST', '/admin/staff', () => button(page, 'Create Staff Member').click())
  check(member.user_id && member.practitioner_profile?.id && member.workspace_role === 'nurse')
  await page.waitForURL(url => url.pathname.startsWith('/staff/') && url.pathname !== '/staff/create')
  return member
}

async function assignPermission(page, member) {
  step('staff access verification')
  await page.goto('/admin/access-grants')
  const proof = page.getByRole('button', { name: /^Confirm (access|appointment) credentials$/ })
  const assign = button(page, 'Assign permission')
  await expect(proof.or(assign).first()).toBeEnabled()
  if (await proof.isVisible()) {
    await proof.click()
    await page.getByLabel('Current password', { exact: true }).fill(env.E2E_ADMIN_PASSWORD)
    await button(page, 'Confirm credentials').click()
  }
  await assign.click()
  step('staff permission review')
  const dialog = page.getByRole('dialog')
  await button(dialog, 'Select ' + member.display_name + ', staff reference ' + member.user_id).click()
  const permission = dialog.getByLabel('Permission', { exact: true })
  const code = hospital ? 'ward.manage_beds' : 'appointment.view'
  await expect(permission.locator('option', { hasText: 'Manage wards and beds' })).toHaveCount(hospital ? 1 : 0)
  await permission.selectOption({ label: hospital ? 'Manage wards and beds' : 'View appointments and visits' })
  await dialog.getByLabel('Reason code', { exact: true }).fill('synthetic_staff_assignment')
  await button(dialog, 'Review permission').click()
  await expect(dialog.getByText(code, { exact: true })).toBeVisible()
  step('staff permission assignment')
  const grant = await exchange(page, 'POST', '/admin/permission-assignments', () => button(dialog, 'Grant permission').click())
  check(grant.grantee_user_id === member.user_id && grant.permission_code === code && grant.status === 'active')
  await button(dialog, 'Done').click()
  await page.reload()
  await expect(page.getByRole('row').filter({ hasText: member.display_name }).filter({ hasText: code })).toBeVisible()
}

async function main() {
  check(env.HMS_E2E_ISOLATED === '1' && ['clinic', 'hospital'].includes(profile))
  check(env.E2E_ADMIN_EMAIL && env.E2E_ADMIN_PASSWORD)
  const apiPort = port(env.HMS_E2E_API_PORT)
  const webPort = port(env.HMS_E2E_WEB_PORT || '4173')
  check(apiPort !== webPort)
  let bootstrap
  if (env.HMS_E2E_FACTOR_FILE) {
    const file = await lstat(env.HMS_E2E_FACTOR_FILE)
    check(file.isFile() && (file.mode & 0o077) === 0)
    bootstrap = (await readFile(env.HMS_E2E_FACTOR_FILE, 'utf8')).trim()
    check(bootstrap && !/\s/.test(bootstrap))
  }
  step('loopback readiness and built assets')
  const local = await startJourneyServer(apiPort, webPort)
  try {
    step('temporary Chromium')
    const browser = await chromium.launch({
      headless: true,
      env: Object.fromEntries(Object.entries(env).filter(([key]) => !/^(HMS_|E2E_|PG|DATABASE_URL)/.test(key))),
    })
    try {
      const context = await browser.newContext({ baseURL: local.origin, viewport: { width: 1440, height: 960 } })
      try {
        const page = await context.newPage()
        page.setDefaultTimeout(12000)
        observe(page)
        await signIn(page, bootstrap)
        await verifyServices(page)
        await intake(page)
        await register(page)
        const ward = hospital ? await addWard(page) : null
        const member = await createPractitioner(page)
        await assignPermission(page, member)
        if (hospital) await assignWard(page, member, ward)
        else await expect(button(page, 'Assign ward')).toHaveCount(0)
        step('runtime checks')
        check(!serverErrors && pageErrors.length === 0)
      } finally {
        await context.close()
      }
    } finally {
      await browser.close()
    }
  } finally {
    await local.close()
  }
  step('PASS')
}

main().catch(error => {
  const line = error.stack?.match(/facility-journey\.mjs:(\d+):/)?.[1]
  console.error('Facility journey failed', { phase, line, pageErrors, serverErrors, failures })
  process.exitCode = 1
})
