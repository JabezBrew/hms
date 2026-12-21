import { afterEach, expect, it, vi } from 'vitest'
import { ADMIN_CAPABILITIES } from '@/shared/constants/roles'
import { userCanAccess } from '@/shared/lib/access'

const runtime = window.__HMS_RUNTIME_CONFIG__

afterEach(() => {
  window.__HMS_RUNTIME_CONFIG__ = runtime
  vi.resetModules()
})

async function routesFor(apiMode) {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode }
  vi.resetModules()
  const [{ adminRoutes }, { staffRoutes }] = await Promise.all([
    import('./routes'), import('@/features/staff/routes'),
  ])
  return new Map([...adminRoutes, ...staffRoutes].map(route => [route.path, route]))
}

it('uses the Rust administration and roster permission codes', () => {
  expect(ADMIN_CAPABILITIES).toEqual({
    AUTHORITY_MANAGE: 'admin.authority.manage',
    STAFF_MANAGE: 'admin.staff.manage',
    FEATURE_ENTITLEMENTS_MANAGE: 'admin.feature_entitlements.manage',
    ROSTER_VIEW: 'roster.view',
    ROSTER_MANAGE: 'roster.manage',
    SYSTEM_OPS_VIEW: 'system.ops.view',
  })
})

it('separates staff management from authority management even for administrators', async () => {
  const routes = await routesFor('rust-v2')
  const administrator = capabilities => ({ role: 'admin', adminAccess: { capabilities } })
  const authority = administrator(['admin.authority.manage'])
  const staff = administrator(['admin.staff.manage'])
  const legacy = administrator(['admin.staff.view', 'admin.audit.view', 'admin.organization.manage'])
  for (const path of ['/staff', '/staff/create', '/staff/:id']) {
    const route = routes.get(path)
    expect(route.features).toContain('admin')
    expect(userCanAccess(staff, route)).toBe(true)
    expect(userCanAccess(authority, route)).toBe(false)
    expect(userCanAccess(legacy, route)).toBe(false)
  }
  for (const path of ['/admin/organization', '/admin/organization/unit-types', '/admin/audit-logs', '/admin/access-grants']) {
    const route = routes.get(path)
    expect(userCanAccess(authority, route)).toBe(true)
    expect(userCanAccess(staff, route)).toBe(false)
    expect(userCanAccess(legacy, route)).toBe(false)
  }
})

it('retains the separate Django staff, roster and audit grants in legacy mode', async () => {
  const routes = await routesFor('django')
  const user = { role: 'staff', adminAccess: { capabilities: ['admin.staff.view', 'admin.audit.view', 'admin.roster.view'] } }
  expect(userCanAccess(user, routes.get('/staff'))).toBe(true)
  expect(userCanAccess(user, routes.get('/staff/create'))).toBe(false)
  expect(userCanAccess(user, routes.get('/admin/audit-logs'))).toBe(true)
  expect(userCanAccess(user, routes.get('/admin/organization/duty-roster'))).toBe(true)
  expect(userCanAccess(user, routes.get('/admin/organization/roster-builder'))).toBe(false)
})
