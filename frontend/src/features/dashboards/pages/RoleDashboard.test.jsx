import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import UnauthorizedPage from '@/pages/UnauthorizedPage'
import FeatureUnavailablePage from '@/pages/FeatureUnavailablePage'
import { workspaceHome, workspaceHomeNeedsFeatures } from '@/shared/lib/workspaceHome'
import { canAccessPath } from '@/shared/lib/workspaceAccess'
import RoleDashboard from './RoleDashboard'

vi.mock('@/hooks/useSystemQueries', () => ({ useSystemCapabilities: () => deployment }))
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user }) }))
vi.mock('@/components/layout/layout', () => ({ Layout: ({ children }) => <main>{children}</main> }))

const runtime = window.__HMS_RUNTIME_CONFIG__
const hospital = {
  patient_registration: true, patient_chronicle: true, ward_task_board: true, wards: true, inpatient_admissions: true,
  nursing_workflows: true, emergency_encounters: true, appointments: true,
  billing: true, laboratory: true, pharmacy: true, inventory: true, dashboards: true,
}
const grants = {
  doctor: ['encounter.manage', 'clinical_documentation.view', 'clinical_documentation.manage'],
  nurse: ['ward.view', 'nursing.task.manage', 'clinical_documentation.view', 'appointment.view'],
  receptionist: ['patient.create', 'appointment.view', 'appointment.manage'],
  lab_technician: ['laboratory.order.manage', 'laboratory.result.verify'],
  pharmacist: ['pharmacy.dispense'],
  store_keeper: ['inventory.view'],
  billing: ['billing.view'],
  admin: ['admin.authority.manage', 'dashboard.view'],
  staff: ['clinical_documentation.view'],
}

function actor(role) {
  return {
    id: 'actor', role,
    accessContext: {
      facility_id: 'facility', active_profile: 'hospital',
      features: ['patients', 'encounters', 'wards', 'admissions', 'nursing', 'emergency', 'appointments',
        'billing', 'inventory', 'laboratory', 'pharmacy', 'dashboards', 'admin'],
      patient_visibility: ['demographics', role === 'billing' ? 'billing' : 'full_clinical'],
    },
    adminAccess: { capabilities: ['system.deployment_capabilities.view', 'patient.demographics.view', ...grants[role]] },
  }
}

let deployment
let user
beforeEach(() => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
  deployment = { data: { features: hospital } }
  user = actor('nurse')
})
afterEach(() => {
  cleanup()
  window.__HMS_RUNTIME_CONFIG__ = runtime
})

function Location() {
  return <span data-testid="destination">{useLocation().pathname}</span>
}

function entry(Component) {
  return (
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<Component />} />
        <Route path="*" element={<Location />} />
      </Routes>
    </MemoryRouter>
  )
}

it.each([
  ['doctor', '/my-work'],
  ['nurse', '/ward-board'],
  ['receptionist', '/dashboards/reception'],
  ['lab_technician', '/laboratory/dashboard'],
  ['pharmacist', '/pharmacy/dispensing'],
  ['store_keeper', '/inventory'],
  ['billing', '/billing'],
  ['admin', '/dashboards/admin'],
])('opens the authorized %s workspace instead of mounting another copy at root', (role, destination) => {
  user = actor(role)
  render(entry(RoleDashboard))
  expect(screen.getByTestId('destination').textContent).toBe(destination)
})

it('keeps stock available without any patient grants and denies unknown inventory destinations', () => {
  user = actor('store_keeper')
  user.adminAccess.capabilities = ['inventory.view', 'inventory.manage', 'system.deployment_capabilities.view']
  user.accessContext.features = ['inventory']
  user.accessContext.patient_visibility = []
  render(entry(RoleDashboard))
  expect(screen.getByTestId('destination').textContent).toBe('/inventory')
  for (const area of ['items', 'analytics', 'requisitions', 'purchase-orders', 'grns', 'internal-requisitions', 'standing-orders']) {
    expect(canAccessPath(user, '/inventory/' + area)).toBe(true)
  }
  for (const path of ['/inventory/controlled', '/inventory/controlled/:id', '/inventory/other', '/patients',
    '/patients/:id/profile', '/patients/:id/chronicle', '/appointments', '/inbox', '/pharmacy/dispensing', '/dashboards/admin']) {
    expect(canAccessPath(user, path)).toBe(false)
  }
  expect(workspaceHome(user, { inventory: false })).toBeNull()
  user.accessContext.features = []
  expect(workspaceHome(user, hospital)).toBeNull()
})

it.each([
  ['unauthorized', UnauthorizedPage],
  ['unavailable', FeatureUnavailablePage],
])('uses the same nursing recovery destination for %s', (_state, Page) => {
  deployment.data.features = { ...hospital, inpatient_admissions: false }
  render(entry(Page))
  fireEvent.click(screen.getByRole('button', { name: 'Go to Dashboard' }))
  expect(screen.getByTestId('destination').textContent).toBe('/triage')
})

it('waits for nursing module discovery and falls back to My Work in clinic mode', () => {
  deployment = { isPending: true }
  const view = render(entry(RoleDashboard))
  expect(screen.queryByTestId('destination')).not.toBeInTheDocument()
  deployment = { data: { features: { patient_chronicle: true, appointments: true } } }
  view.rerender(entry(RoleDashboard))
  expect(screen.getByTestId('destination').textContent).toBe('/my-work')
})

it('skips a ward with no grant and never opens a disabled or unauthorized departmental home', () => {
  user.adminAccess.capabilities = user.adminAccess.capabilities.filter(grant => grant !== 'ward.view')
  expect(workspaceHome(user, hospital)).toBe('/triage')
  expect(workspaceHome(actor('billing'), { billing: false })).toBeNull()
  expect(workspaceHome({ ...actor('admin'), adminAccess: { capabilities: [] } }, hospital)).toBeNull()
  expect(workspaceHome({ role: 'staff' }, hospital)).toBeNull()
  expect(workspaceHome(null, hospital)).toBeNull()
})

it.each(['admin.staff.manage', 'admin.authority.manage', 'admin.feature_entitlements.manage', 'system.ops.view'])(
  'preserves dashboard access with %s while keeping the selected clinical home',
  grant => {
    user = actor('nurse')
    user.adminAccess.capabilities.push(grant)
    expect(canAccessPath(user, '/dashboards/admin')).toBe(false)
    user.adminAccess.capabilities.push('dashboard.view')
    expect(canAccessPath(user, '/dashboards/admin')).toBe(true)
    expect(workspaceHome(user, hospital)).toBe('/ward-board')
  },
)

it('denies the admin dashboard for an admin label with only snapshot and roster grants', () => {
  user = actor('admin')
  user.adminAccess.capabilities = ['dashboard.view', 'roster.manage', 'roster.view']
  expect(canAccessPath(user, '/dashboards/admin')).toBe(false)
  expect(workspaceHome(user, hospital)).toBeNull()
})

it('offers settings instead of a recovery loop when no home is authorized', () => {
  user = { role: 'staff' }
  render(entry(UnauthorizedPage))
  fireEvent.click(screen.getByRole('button', { name: 'Go to Settings' }))
  expect(screen.getByTestId('destination').textContent).toBe('/settings')
})

it('lands read-only staff in the permitted directory without needing a ward or roster', () => {
  user = actor('staff')
  user.accessContext.features = ['patients', 'encounters']
  user.accessContext.patient_visibility = ['demographics', 'clinical_summary']
  expect(workspaceHome(user, hospital)).toBe('/patients')
  expect(workspaceHome(user, { patient_registration: false })).toBeNull()
  user.accessContext.patient_visibility = ['clinical_summary']
  expect(workspaceHome(user, hospital)).toBeNull()
})

it.each(['staff', 'lab_technician'])('opens only authorized laboratory setup for a catalog-only %s', role => {
  user = actor(role)
  user.adminAccess.capabilities = ['laboratory.catalog.manage']
  user.accessContext.features = ['laboratory']
  user.accessContext.patient_visibility = []
  deployment = { admissionDenied: true, isPending: true }
  expect(workspaceHomeNeedsFeatures(user)).toBe(false)
  render(entry(RoleDashboard))
  expect(screen.getByTestId('destination').textContent).toBe('/laboratory/catalog-administration')
  user.accessContext.features = []
  expect(workspaceHome(user, hospital)).toBeNull()
})

it('prioritizes the worklist for a technician with both laboratory duties', () => {
  user = actor('lab_technician')
  user.adminAccess.capabilities.push('laboratory.catalog.manage')
  expect(workspaceHomeNeedsFeatures(user)).toBe(true)
  expect(workspaceHome(user, hospital)).toBe('/laboratory/dashboard')
})

it('never sends a nurse without clinical access to any queue, even at a fully enabled facility', () => {
  user.adminAccess.capabilities = ['system.deployment_capabilities.view', 'patient.demographics.view']
  expect(workspaceHome(user, hospital)).toBeNull()
  expect(workspaceHomeNeedsFeatures(user)).toBe(false)
})

it('uses the permitted queue when a limited role cannot read its overview', () => {
  const claims = actor('billing')
  claims.accessContext.features.push('nhis')
  claims.adminAccess.capabilities = ['patient.demographics.view', 'nhis.claim.manage']
  expect(workspaceHome(claims, { ...hospital, insurance_claims: true })).toBe('/billing/claims')
  expect(workspaceHome(claims, hospital)).toBeNull()
  const stock = actor('store_keeper')
  stock.adminAccess.capabilities = ['inventory.manage']
  expect(workspaceHome(stock, hospital)).toBe('/inventory/transfers')
})
