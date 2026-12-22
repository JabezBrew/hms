// Isolated loopback fixtures only. Receive synthetic credentials from the
// provisioner on stdin. Never print page content, account data or URLs.
import { json } from 'node:stream/consumers'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { chromium, expect } from '@playwright/test'
import { startJourneyServer } from './facility-journey-server.mjs'

const env = process.env
const profile = env.HMS_E2E_PROFILE
const hospital = profile === 'hospital'
const clinical = ['/inbox', '/patients', '/appointments']
const menus = {
  admin: ['/dashboards/admin', '/admin/organization', '/staff', '/admin/audit-logs'],
  doctor: ['/my-work', ...(hospital ? ['/ward-board'] : []), ...clinical],
  nurse: [...(hospital ? ['/ward-board', '/triage'] : ['/my-work']), ...clinical],
  receptionist: ['/dashboards/reception', '/appointments', '/patients', ...(hospital ? ['/admissions/requests'] : [])],
  lab_technician: ['/laboratory/dashboard', '/laboratory/catalog'],
  pharmacist: ['/pharmacy/dispensing', '/inventory', '/inventory/procurement'],
  store_keeper: ['/inventory', '/inventory/procurement'],
  billing: ['/billing', '/billing/invoices', '/billing/claims', '/billing/catalog'],
}
const headings = {
  '/dashboards/admin': 'Admin Dashboard',
  '/my-work': 'My Work',
  '/dashboards/reception': 'Reception Dashboard',
  '/laboratory/dashboard': 'Laboratory Worklist',
  '/pharmacy/dispensing': 'Pharmacy Dispensing',
  '/inventory': 'Inventory Dashboard',
  '/billing': 'Billing Dashboard',
}
const roles = Object.keys(menus)
const identities = new Set()
const clinicalAccess = new Map()
let phase = 'preflight'

function check(condition) {
  if (!condition) throw new Error('Role verification failed')
}

function port(value) {
  const result = Number(value)
  check(Number.isInteger(result) && result >= 1024 && result <= 65535)
  return result
}

async function authResponse(page, endpoint, action) {
  const method = endpoint === 'me' ? 'GET' : 'POST'
  const url = new URL('/api/v2/auth/' + endpoint, page.url()).href
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url() === url && r.request().method() === method),
    action(),
  ])
  check(response.ok())
  const { data } = await response.json()
  if (endpoint === 'login') check(data.status === 'authenticated')
  return endpoint === 'me' ? data : data.user
}

function checkIdentity(user, account, original) {
  check(user.id && user.facility_id && user.active_profile === profile)
  check(user.role === account.role && user.email === account.email)
  if (account.role === 'store_keeper') {
    // Login, refresh and /me must all return the same stock-only authority.
    check(isDeepStrictEqual([...user.permissions].sort(), [
      'auth.me.view', 'inventory.manage', 'inventory.view', 'system.deployment_capabilities.view',
    ]))
    check(isDeepStrictEqual(user.features, ['inventory']))
    check(isDeepStrictEqual(user.patient_visibility, []))
  }
  if (original) {
    check(user.id === original.id && user.facility_id === original.facility_id)
  } else {
    check(!identities.has(user.id))
    identities.add(user.id)
    if (user.role === 'doctor' || user.role === 'nurse') {
      // These two accounts deliberately share every grant, even in Clinic
      // mode, so a permission-only guess cannot satisfy this check.
      const { permissions, features, patient_visibility: visibility } = user
      check(permissions.includes('clinical_documentation.manage'))
      clinicalAccess.set(user.role, [permissions, features, visibility].map(values => new Set(values)))
    }
  }
}

async function checkMenu(sidebar, role, active) {
  const links = sidebar.getByRole('link')
  await expect.poll(() => links.evaluateAll(nodes => nodes.map(node => node.getAttribute('href'))))
    .toEqual([...menus[role], '/settings'])
  await expect(sidebar.locator('a[aria-current="page"]')).toHaveAttribute('href', active)
}

async function checkHome(page, sidebar, role) {
  const [home] = menus[role]
  const main = page.getByRole('main')
  if (home === '/ward-board') {
    // Each hospital nurse has one assigned ward. A generic picker or denial
    // must not pass just because the initial Ward Board title rendered.
    await expect(page).toHaveURL(url => /^\/wards\/[0-9a-f-]{36}\/board$/.test(url.pathname))
    await expect(main.getByRole('tablist', { name: 'Ward board views' })).toBeVisible()
  } else {
    await expect(page).toHaveURL(url => url.pathname === home)
    await expect(main.getByRole('heading', { name: headings[home], exact: true })).toBeVisible()
  }
  await checkMenu(sidebar, role, home)
}

async function journey(page, origin, account) {
  const { role, email, password } = account
  const sidebar = page.getByRole('navigation', { name: 'Main navigation' })
  let errors = 0
  page.on('pageerror', () => { errors++ })
  page.on('response', response => { if (response.status() >= 500) errors++ })
  if (role === 'store_keeper') {
    // Count requests even if a later route change cancels the response.
    page.on('request', request => {
      if (/^\/api\/v2\/(patients|pharmacy|laboratory|billing|appointments|care-areas|admissions|encounters)(\/|$)/.test(new URL(request.url()).pathname)) errors++
    })
  }
  page.setDefaultTimeout(12000)
  phase = 'sign in'
  await page.goto('/login')
  check(new URL(page.url()).origin === origin)
  await page.locator('#email').fill(email)
  await page.locator('#password').fill(password)
  const login = await authResponse(page, 'login', () => page.getByRole('button', { name: 'Sign In', exact: true }).click())
  checkIdentity(login, account)
  phase = 'landing'
  await checkHome(page, sidebar, role)

  phase = 'session refresh'
  const refreshed = await authResponse(page, 'refresh', () => page.reload())
  checkIdentity(refreshed, account, login)
  await checkHome(page, sidebar, role)
  if (role === 'store_keeper') {
    phase = 'stock and procurement'
    await expect(page.getByText('Active inventory items', { exact: true })).toBeVisible()
    await expect(page.locator('a[href^="/inventory/controlled"]')).toHaveCount(0)
    await sidebar.locator('a[href="/inventory/procurement"]').click()
    await expect(page.getByLabel('Purchase requisitions', { exact: true })).toBeVisible()
    await checkMenu(sidebar, role, '/inventory/procurement')
  }

  phase = 'profile'
  const current = await authResponse(page, 'me', () => sidebar.getByRole('link', { name: 'Settings', exact: true }).click())
  checkIdentity(current, account, login)
  await expect(page).toHaveURL(url => url.pathname === '/settings')
  const main = page.getByRole('main')
  await expect(main.getByRole('heading', { name: 'Profile', exact: true })).toBeVisible()
  await expect(main.locator('#email')).toHaveValue(email)
  const label = role.split('_').map(word => word[0].toUpperCase() + word.slice(1)).join(' ')
  await expect(main.locator('form').getByText(label, { exact: true })).toBeVisible()
  await checkMenu(sidebar, role, '/settings')

  phase = 'return home'
  await sidebar.locator(`a[href="${menus[role][0]}"]`).click()
  await checkHome(page, sidebar, role)
  phase = 'denied workspace and recovery'
  await page.goto(role === 'admin' ? '/my-work' : '/dashboards/admin')
  await expect(page).toHaveURL(url => url.pathname === '/unauthorized')
  await expect(page.getByRole('heading', { name: 'Access Denied', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Go to Dashboard', exact: true }).click()
  await checkHome(page, sidebar, role)
  if (!['doctor', 'nurse'].includes(role)) {
    phase = 'patient visibility'
    // A local random sentinel lets us detect an attempted patient fetch,
    // including requests cancelled by the route guard before a response.
    const sentinel = randomUUID()
    let requests = 0
    const observe = req => {
      if (new URL(req.url()).pathname.startsWith('/api/') && req.url().includes(sentinel)) requests++
    }
    page.on('request', observe)
    const record = '/patients/' + sentinel + '/'
    const denied = [record + 'chronicle', record + 'chronicle/print']
    if (!['billing', 'receptionist'].includes(role)) denied.push(record + 'profile')
    if (role === 'store_keeper') denied.push('/patients', '/inventory/controlled')
    for (const path of denied) {
      await page.goto(path)
      await expect(page).toHaveURL(url => url.pathname === '/unauthorized')
      await expect(page.getByRole('heading', { name: 'Access Denied', exact: true })).toBeVisible()
      check(!(await page.title()).includes(sentinel))
    }
    await page.getByRole('button', { name: 'Go to Dashboard', exact: true }).click()
    await checkHome(page, sidebar, role)
    page.off('request', observe)
    check(requests === 0)
  }

  phase = 'mobile navigation'
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(sidebar).toBeHidden()
  const toggle = page.getByTitle('Toggle navigation', { exact: true })
  await toggle.click()
  await checkMenu(sidebar, role, menus[role][0])
  await sidebar.getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(sidebar).toBeHidden()
  await expect(main.getByRole('heading', { name: 'Profile', exact: true })).toBeVisible()
  await toggle.click()
  await checkMenu(sidebar, role, '/settings')
  await sidebar.locator(`a[href="${menus[role][0]}"]`).click()
  await expect(sidebar).toBeHidden()
  await page.setViewportSize({ width: 1366, height: 768 })
  await checkHome(page, sidebar, role)
  check(errors === 0)
}

async function main() {
  check(env.HMS_E2E_ISOLATED === '1' && ['hospital', 'clinic'].includes(profile))
  const apiPort = port(env.HMS_E2E_API_PORT)
  const webPort = port(env.HMS_E2E_WEB_PORT)
  check(apiPort !== webPort)
  const accounts = await json(process.stdin)
  check(Array.isArray(accounts) && accounts.length === roles.length)
  check(roles.every(role => accounts.some(account => account.role === role && account.email && account.password)))
  check(new Set(accounts.map(account => account.email.toLowerCase())).size === roles.length)
  const local = await startJourneyServer(apiPort, webPort)
  try {
    const browser = await chromium.launch({
      headless: true,
      env: Object.fromEntries(Object.entries(env).filter(([key]) => !/^(HMS_|E2E_|PG|DATABASE_URL)/.test(key))),
    })
    try {
      for (const account of accounts) {
        const context = await browser.newContext({ baseURL: local.origin, viewport: { width: 1366, height: 768 } })
        try {
          await journey(await context.newPage(), local.origin, account)
          console.log(profile, account.role, 'PASS')
        } catch (error) {
          const line = error.stack?.match(/facility-role-journey\.mjs:(\d+):/)?.[1]
          console.error(profile, account.role, 'FAIL', { phase, line })
          process.exitCode = 1
        } finally {
          await context.close()
        }
      }
      check(identities.size === roles.length)
      console.log(profile, 'distinct authenticated users', identities.size)
      phase = 'clinical access comparison'
      check(clinicalAccess.size === 2 && isDeepStrictEqual(clinicalAccess.get('doctor'), clinicalAccess.get('nurse')))
      console.log(profile, 'identical doctor and nurse grants, features and visibility PASS')
    } finally {
      await browser.close()
    }
  } finally {
    await local.close()
  }
}

main().catch(() => {
  console.error('Isolated role verification failed', { phase })
  process.exitCode = 1
})
