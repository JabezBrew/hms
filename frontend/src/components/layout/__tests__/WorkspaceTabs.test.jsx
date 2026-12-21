import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { WorkspaceTabs } from '../WorkspaceTabs'

const session = vi.hoisted(() => ({}))
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: session.user }) }))
vi.mock('@/hooks/useSystemQueries', () => ({
  useSystemCapabilities: () => ({ data: { features: session.features } }),
}))

const grants = {
  billing: ['billing.view', 'billing.manage', 'nhis.claim.manage'],
  lab_technician: ['laboratory.order.manage', 'laboratory.result.verify', 'laboratory.catalog.manage'],
  store_keeper: ['inventory.view', 'inventory.manage'],
  admin: ['appointment.view', 'appointment.manage', 'ward.view', 'ward.manage_beds', 'roster.view',
    'admin.staff.manage', 'admin.authority.manage', 'clinical_documentation.view',
    'laboratory.catalog.manage', 'billing.view', 'billing.manage', 'inventory.view', 'inventory.manage',
    'system.ops.view'],
}

const originalLocation = window.location
beforeEach(() => {
  window.location = { ...originalLocation, hostname: 'hospital.example.invalid' }
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2', opsDashboardHosts: ['ops.example.invalid'] })
})

afterEach(() => {
  window.location = originalLocation
  cleanup()
  vi.unstubAllGlobals()
})

function open(role, url, { permissions = grants[role], features = {} } = {}) {
  const services = ['admin', 'wards', 'appointments', 'department_rosters', 'inventory', 'pharmacy',
    'billing', 'nhis', 'admissions', 'encounters', 'laboratory', 'patients']
  session.user = {
    id: 'operator', role,
    adminAccess: {
      capabilities: ['system.deployment_capabilities.view', 'patient.demographics.view', ...permissions],
    },
    accessContext: {
      active_profile: 'hospital', facility_id: 'facility', features: services,
      patient_visibility: ['demographics', 'laboratory', 'billing'],
    },
  }
  session.features = {
    ...Object.fromEntries(services.map(service => [service, true])),
    audit: true, insurance_claims: true, inpatient_admissions: true, discharge_workflows: true,
    clinical_notes: true, patient_chronicle: true, ...features,
  }
  return render(<MemoryRouter initialEntries={[url]}><WorkspaceTabs /></MemoryRouter>)
}

function links(name) {
  return within(screen.getByRole('navigation', { name })).getAllByRole('link')
}

describe('department workspace navigation', () => {
  it.each([
    ['lab_technician', '/laboratory/results?result=selected', 'Laboratory', 'Results'],
    ['billing', '/billing/psp', 'Overview & Cash', 'Reconciliation'],
    ['billing', '/billing/invoices/selected?payment=record', 'Invoices & Payments', 'Invoices'],
    ['billing', '/billing/discharges?case=selected', 'Invoices & Payments', 'Discharge Clearance'],
    ['billing', '/billing/nhis/mappings', 'Insurance & Claims', 'Service Mappings'],
    ['store_keeper', '/inventory/purchase-orders/selected', 'Procurement', 'Purchase Orders'],
    ['store_keeper', '/inventory/suppliers/selected', 'Procurement', 'Suppliers'],
    ['admin', '/staff/selected', 'Staff & Access', 'Staff Directory'],
    ['admin', '/admin/organization/roster-builder', 'Staff & Access', 'Duty Roster'],
    ['admin', '/admin/organization/unit-types', 'Organization', 'Unit Types'],
    ['admin', '/inventory/catalog/selected', 'Clinical & Catalog Setup', 'Inventory Catalog'],
    ['admin', '/laboratory/catalog-administration/tests/selected', 'Clinical & Catalog Setup', 'Lab Catalog Admin'],
  ])('selects the %s view for %s and never copies record state into navigation', (role, url, group, title) => {
    open(role, url)
    const items = links(group)
    expect(items.filter(link => link.getAttribute('aria-current') === 'page').map(link => link.textContent)).toEqual([title])
    items.forEach(link => expect(link.getAttribute('href')).not.toMatch(/selected|\?/))
  })

  it('keeps the stock request and transfer queues together, separate from procurement', async () => {
    const user = userEvent.setup()
    open('store_keeper', '/inventory/items/selected')
    expect(screen.getByRole('link', { name: 'Locations' })).toHaveAttribute('href', '/inventory/locations')
    expect(screen.queryByRole('link', { name: 'Controlled' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('link', { name: 'Transfers & Requests' }))
    expect(screen.getByRole('link', { name: 'Transfers' })).toHaveAttribute('href', '/inventory/transfers')
    expect(screen.getByRole('link', { name: 'Stock Requests' })).toHaveAttribute('href', '/inventory/requisitions')
    expect(screen.queryByRole('link', { name: 'Purchase Orders' })).not.toBeInTheDocument()
  })

  it('opens supplier, item and category management from purchase requisitions', async () => {
    const user = userEvent.setup()
    open('store_keeper', '/inventory/procurement')
    expect(screen.getByRole('link', { name: 'Suppliers' })).toHaveAttribute('href', '/inventory/suppliers')
    await user.click(screen.getByRole('link', { name: 'Catalog & Categories' }))
    expect(screen.getByRole('link', { name: 'Catalog' })).toHaveAttribute('href', '/inventory/catalog')
    expect(screen.getByRole('link', { name: 'Categories' })).toHaveAttribute('href', '/inventory/categories')
  })

  it('offers only the supported discharge workflow, even with admission management', () => {
    open('billing', '/billing/invoices', { permissions: [...grants.billing, 'admission.manage'] })
    expect(links('Invoices & Payments').map(link => link.textContent)).toEqual(['Invoices', 'Payments', 'Discharge Clearance'])
    expect(screen.queryByRole('link', { name: 'Admission Clearance' })).not.toBeInTheDocument()
  })

  it('hides discharge clearance when discharge workflows are disabled', () => {
    open('billing', '/billing/payments', {
      features: { admissions: false, inpatient_admissions: false, discharge_workflows: false },
    })
    expect(links('Invoices & Payments').map(link => link.textContent)).toEqual(['Invoices', 'Payments'])
  })

  it('pairs catalog administration with test browsing only for authorized lab staff', () => {
    const { rerender } = open('lab_technician', '/laboratory/catalog')
    expect(links('Laboratory catalog').map(link => link.textContent)).toEqual(['Test Catalog', 'Catalog Administration'])
    session.user.adminAccess.capabilities = session.user.adminAccess.capabilities.filter(grant => grant !== 'laboratory.catalog.manage')
    rerender(<MemoryRouter><WorkspaceTabs /></MemoryRouter>)
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
  })

  it('keeps operations off a regular hospital host even with the ops grant', () => {
    open('admin', '/admin/audit-logs')
    expect(screen.queryByRole('link', { name: 'Ops Dashboard' })).not.toBeInTheDocument()
  })

  it('links to operations on an authorized ops host', () => {
    window.location.hostname = 'ops.example.invalid'
    open('admin', '/admin/audit-logs')
    expect(screen.getByRole('link', { name: 'Ops Dashboard' })).toHaveAttribute('href', '/system/ops')
  })

  it.each(['/wards/selected/board', '/my-work', '/settings', '/patients/selected/chronicle', '/billing/admissions'])(
    'keeps setup views out of %s', url => {
      open('admin', url)
      expect(screen.queryByRole('navigation')).not.toBeInTheDocument()
    },
  )
})
