import { readFileSync } from 'node:fs'
import { Suspense } from 'react'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { dischargeApi } from '@/features/discharge/api'
import { v2Api } from '@/lib/api/v2/client'
import { AuthContext } from '@/lib/auth/AuthContext'
import { scrubRouteLabel } from '@/lib/observability/rum'
import { recordResults } from '@/shared/components/omni-search/recordResults'
import { canAccessPath } from '@/shared/lib/workspaceAccess'
import { featureRoutes } from './featureRoutes'
import { renderRoutes } from './renderRoutes'

vi.mock('@/lib/api/v2/runtime', async importOriginal => ({
  ...await importOriginal(), isRustV2ApiMode: () => true,
}))
vi.mock('@/lib/api/v2/client', () => ({ v2Api: { getDischargeById: vi.fn() } }))
vi.mock('@/lib/api-client', () => ({ apiClient: {} }))
vi.mock('@/lib/auth', async () => import('@/lib/auth/AuthContext'))
vi.mock('@/components/layout/layout', () => ({ Layout: ({ children }) => children }))
vi.mock('@/shared/hooks/usePageMeta', () => ({ PageMeta: () => null }))
vi.mock('@/hooks/useSystemQueries', () => ({
  useSystemCapabilities: () => ({ data: { features: deployment } }),
}))
vi.mock('@/features/encounters/hooks/useEncounterQueries', () => ({
  useEncounterHandoff: id => ({
    isFetchedAfterMount: true,
    data: { id, patient_id: ids[1], v2_status: 'in_progress' },
  }),
}))

const services = ['patients', 'appointments', 'encounters', 'wards', 'nursing', 'admissions',
  'referrals', 'laboratory', 'pharmacy', 'inventory', 'billing', 'nhis', 'admin', 'dashboards']
const deployment = Object.fromEntries([...services, 'patient_registration', 'patient_chronicle',
  'outpatient_encounters', 'inpatient_admissions', 'ward_task_board', 'nursing_workflows',
  'discharge_workflows', 'insurance_claims'].map(key => [key, true]))

const grants = {
  doctor: ['encounter.view', 'encounter.manage', 'clinical_documentation.view', 'clinical_documentation.manage',
    'referral.manage', 'appointment.view', 'admission.manage', 'ward.view'],
  nurse: ['ward.view', 'admission.manage', 'nursing.task.manage', 'clinical_documentation.view'],
  receptionist: ['appointment.view', 'appointment.manage', 'patient.create', 'encounter.view'],
  admin: ['admin.staff.manage'],
  lab_technician: ['laboratory.order.manage', 'laboratory.result.verify'],
  pharmacist: ['pharmacy.dispense'],
  billing: ['billing.view', 'billing.manage', 'nhis.claim.manage'],
  store_keeper: ['inventory.view', 'inventory.manage'],
}

const visibility = {
  doctor: 'full_clinical', nurse: 'full_clinical', pharmacist: 'prescription',
  lab_technician: 'laboratory', billing: 'billing',
}

function actor(role) {
  return {
    id: 'synthetic-user', role,
    accessContext: { active_profile: 'hospital', facility_id: 'synthetic-facility', features: services,
      patient_visibility: ['demographics', visibility[role]].filter(Boolean) },
    adminAccess: { capabilities: ['system.deployment_capabilities.view', 'patient.demographics.view', ...grants[role]] },
  }
}

// Keep templates in the test names and use only synthetic opaque IDs in the router.
const ids = [1, 2, 3].map(n => `00000000-0000-4000-8000-00000000000${n}`)
function materialize(template) {
  let index = 0
  return template.replaceAll('{}', () => ids[index++])
}

const searchLinks = [
  ['patients', 'doctor', '/patients/{}', '/patients/:id/chronicle'],
  ['staff', 'admin', '/staff/{}', '/staff/:id'],
  ['wards', 'nurse', '/wards/{}', '/wards/:wardId'],
  ['appointments', 'receptionist', '/appointments/{}', '/appointments/:id'],
  ['encounters', 'doctor', '/encounters/{}', '/encounters/:id'],
  ['admissions', 'doctor', '/admissions/{}', '/admissions/:admissionId'],
  ['visits', 'doctor', '/clinics/{}/waiting-room?visit={}', '/clinics/:clinicId/waiting-room'],
  ['clinics', 'receptionist', '/appointments?tab=sessions&clinic={}', '/appointments'],
  ['laboratory', 'lab_technician', '/laboratory/catalog?tab=tests&test={}', '/laboratory/catalog'],
  ['laboratory', 'lab_technician', '/laboratory/catalog?tab=panels&panel={}', '/laboratory/catalog'],
  ['laboratory', 'lab_technician', '/laboratory/orders?order={}', '/laboratory/orders'],
  ['laboratory', 'lab_technician', '/laboratory/results?result={}', '/laboratory/results'],
  ['billing', 'billing', '/billing/catalog?service={}', '/billing/catalog'],
  ['billing', 'billing', '/billing/invoices/{}', '/billing/invoices/:id'],
  ['billing', 'billing', '/billing/invoices/{}?payment={}', '/billing/invoices/:id'],
  ['billing', 'billing', '/billing/claims?claim={}', '/billing/claims'],
  ['inventory', 'store_keeper', '/inventory/items/{}', '/inventory/items/:id'],
  ['inventory', 'store_keeper', '/inventory/items?location={}', '/inventory/items'],
  ['inventory', 'store_keeper', '/inventory/suppliers/{}', '/inventory/suppliers/*'],
  ['inventory', 'store_keeper', '/inventory/purchase-orders/{}', '/inventory/purchase-orders/:id'],
  ['referrals', 'doctor', '/referrals/inbox?referral={}', '/referrals/inbox'],
  ['referrals', 'doctor', '/appointments?tab=waitlist&waitlist={}', '/appointments'],
]

const dischargeLinks = [
  ['follow_up', 'receptionist', '/appointments/create?patient={}', '/appointments/create'],
  ['discharge_summary', 'doctor', '/patients/{}?action=medical_discharge_summary&summary_case={}&visit={}', '/patients/:id/chronicle'],
  ['nursing_release', 'nurse', '/ward-board?view=discharge&patient={}&case={}', '/ward-board'],
  ['billing_clearance', 'billing', '/billing/discharges?case={}', '/billing/discharges'],
  ['pharmacy_clearance', 'pharmacist', '/pharmacy/dispensing?patient={}&discharge={}', '/pharmacy/dispensing'],
]

// Exercise the actual guarded router and patient handoff. Replace terminal data
// pages with a location probe so a wildcard redirect cannot count as success.
function Destination({ pattern }) {
  const { pathname, search } = useLocation()
  return <output data-pattern={pattern}>{pathname}{search}</output>
}

const routes = featureRoutes.map(route => {
  if (route.path === '/patients/:id' || route.path === '/encounters/:id/workspace') return route
  return { ...route, component: Destination, props: { pattern: route.path } }
})

function open(user, href) {
  render(
    <AuthContext.Provider value={{ user, isAuthenticated: true, sessionReady: true }}>
      <MemoryRouter initialEntries={[href]}>
        <Suspense fallback={null}>
          <Routes>
            {renderRoutes(routes)}
            <Route path="/unauthorized" element={<output>Denied</output>} />
            <Route path="/feature-unavailable" element={<output>Disabled</output>} />
            <Route path="*" element={<output>Unmatched</output>} />
          </Routes>
        </Suspense>
      </MemoryRouter>
    </AuthContext.Provider>
  )
  return screen.findByRole('status')
}

async function checkDestination(role, href, pattern) {
  const user = actor(role)
  expect(canAccessPath(user, pattern)).toBe(true)
  const destination = await open(user, href)
  expect(destination).toHaveAttribute('data-pattern', pattern)
  const expected = pattern.startsWith('/patients/:id/')
    ? href.replace(`/patients/${ids[0]}`, `/patients/${ids[0]}/${pattern.split('/').at(-1)}`)
    : href
  expect(destination.textContent).toBe(expected)
  const label = scrubRouteLabel(destination.textContent)
  expect(label).not.toContain('?')
  for (const id of ids) expect(label).not.toContain(id)
}

describe('Rust V2 deep link contract', () => {
  it('covers every SQL search destination and Rust discharge format string', () => {
    const read = file => readFileSync(`../backend-rs/crates/hms-db/src/${file}`, 'utf8')
    const search = ['patient_search_document.sql', 'search.rs'].flatMap(file =>
      [...read(file).matchAll(/^\s*('\/[^\n,]+),/gm)].map(([, expression]) =>
        expression.replace(/\w+\.id::text/g, '{}').replace(/\s*\|\|\s*|'/g, '')))
    expect(search.sort()).toEqual(searchLinks.map(row => row[2]).sort())
    const discharge = [...read('ward/discharge_cases.rs').matchAll(/format!\(\s*"(\/[^"]+)"/g)]
      .map(([, path]) => path.replace('{encounter}', '{}'))
    expect([...new Set(discharge)].sort()).toEqual(dischargeLinks.map(row => row[2]).sort())
  })

  it.each(searchLinks)('opens %s as %s via %s', (type, role, template, pattern) => {
    const route = materialize(template)
    const result = { id: ids[0], title: 'private-label', subtitle: 'private-subtitle', route_path: route }
    const groups = recordResults({ [type]: [result] }, { effectiveQuery: 'private-query' }, {
      role, isAdmin: role === 'admin', canOpenEncounterWorkspace: false,
    })
    const href = groups[0]?.rows[0]?.href
    expect(href).toBe(route)
    return checkDestination(role, href, pattern)
  })

  it.each(dischargeLinks)('opens %s as %s via %s', async (kind, role, template, pattern) => {
    const path = materialize(template)
    v2Api.getDischargeById.mockResolvedValueOnce({ data: {
      id: ids[1], patient_id: ids[0], encounter_id: ids[2], patient_display_name: 'private-label',
      schedule_follow_up_action: { path }, blockers: [{ blocker_type: kind, workflow_path: path }],
    } })
    const discharge = await dischargeApi.getCase(ids[1])
    const href = kind === 'follow_up' ? discharge.schedule_follow_up_action.path : discharge.blockers[0].workflow_path
    expect(href).toBe(path)
    await checkDestination(role, href, pattern)
  })

  it.each(['receptionist', 'billing'])('resolves a patient search to demographics for %s', role => {
    return checkDestination(role, materialize('/patients/{}'), '/patients/:id/profile')
  })

  it('opens a direct authorized chart link with the selected visit', async () => {
    const href = materialize('/patients/{}/chronicle?visit={}')
    const destination = await open(actor('doctor'), href)
    expect(destination).toHaveAttribute('data-pattern', '/patients/:id/chronicle')
    expect(destination.textContent).toBe(href)
  })

  it.each([...searchLinks, ...dischargeLinks])('blocks %s for %s after grants are revoked via %s', async (_, role, template) => {
    const user = { ...actor(role), adminAccess: { capabilities: ['system.deployment_capabilities.view'] } }
    const destination = await open(user, materialize(template))
    expect(destination.textContent).toMatch(/^(Denied|Disabled)$/)
  })

  it('hands clinical encounter searches to Chronicle with the original visit and no implicit write', async () => {
    const user = actor('doctor')
    const item = { id: ids[0], route_path: materialize('/encounters/{}') }
    const groups = recordResults({ encounters: [item] }, { effectiveQuery: 'private-query' }, { role: user.role })
    const destination = await open(user, groups[0].rows[0].href)
    expect(destination).toHaveAttribute('data-pattern', '/patients/:id/chronicle')
    expect(destination.textContent).toBe(`/patients/${ids[1]}/chronicle?visit=${ids[0]}`)
  })

  it('denies a direct clinical record link without chart authority', async () => {
    const user = actor('receptionist')
    expect(canAccessPath(user, '/patients/:id/chronicle')).toBe(false)
    expect(await open(user, materialize('/patients/{}/chronicle'))).toHaveTextContent('Denied')
  })

  it.each(['lab_technician', 'pharmacist', 'store_keeper', 'admin'])(
    'blocks patient directory and profile deep links for %s with demographics', async role => {
      const user = actor(role)
      expect(canAccessPath(user, '/patients')).toBe(false)
      expect(canAccessPath(user, '/patients/:id')).toBe(false)
      expect(await open(user, materialize('/patients/{}/profile'))).toHaveTextContent('Denied')
    },
  )

  it.each(['receptionist', 'billing', 'lab_technician', 'pharmacist', 'store_keeper', 'admin'])(
    'protects both Chronicle and its printable copy for %s even with a read grant', async role => {
      const user = actor(role)
      user.adminAccess.capabilities.push('clinical_documentation.view')
      user.accessContext.patient_visibility.push('full_clinical')
      expect(canAccessPath(user, '/patients/:id/chronicle')).toBe(false)
      expect(await open(user, materialize('/patients/{}/chronicle/print'))).toHaveTextContent('Denied')
    },
  )

  it('requires separate bedside authority for an administrator who also treats patients', async () => {
    const user = actor('admin')
    user.adminAccess.capabilities.push('clinical_documentation.view', 'nursing.task.manage')
    expect(canAccessPath(user, '/patients/:id/chronicle')).toBe(false)
    user.accessContext.patient_visibility.push('full_clinical')
    expect(await open(user, materialize('/patients/{}/chronicle'))).toHaveAttribute('data-pattern', '/patients/:id/chronicle')
  })

  it.each(['admin', 'receptionist', 'billing', 'store_keeper', 'lab_technician', 'pharmacist'])(
    'never uses queue grants alone for %s to open clinical details', async role => {
      const user = actor(role)
      user.adminAccess.capabilities.push('ward.view', 'admission.manage', 'encounter.view')
      expect(canAccessPath(user, '/ward-board')).toBe(false)
      expect(canAccessPath(user, '/wards/:wardId/board')).toBe(false)
      expect(canAccessPath(user, '/encounters')).toBe(false)
      expect(await open(user, materialize('/encounters/{}'))).toHaveTextContent('Denied')
    },
  )

  it('preserves administrative ward setup without opening any patient worklist', () => {
    const user = actor('admin')
    user.adminAccess.capabilities.push('ward.view', 'ward.manage_beds', 'appointment.view', 'admission.manage')
    for (const path of ['/wards', '/wards/:wardId/edit', '/appointments/services']) expect(canAccessPath(user, path)).toBe(true)
    for (const path of ['/admissions/requests', '/appointments', '/clinics/:clinicId/waiting-room']) expect(canAccessPath(user, path)).toBe(false)
  })

  it.each(['store_keeper', 'admin'])('keeps the controlled patient register out of the %s workspace', async role => {
    const user = actor(role)
    user.adminAccess.capabilities.push('controlled_substance.manage', 'inventory.view')
    expect(canAccessPath(user, '/inventory')).toBe(true)
    expect(canAccessPath(user, '/inventory/controlled')).toBe(false)
    expect(await open(user, materialize('/inventory/controlled/{}'))).toHaveTextContent('Denied')
  })

  it.each([
    ['doctor', '/patients/{}/chronicle'], ['nurse', '/patients/{}/chronicle/print'],
    ['billing', '/billing/invoices/{}'], ['billing', '/patients/{}/profile'],
    ['lab_technician', '/laboratory/orders'], ['pharmacist', '/pharmacy/dispensing'],
  ])('denies %s access to %s after visibility is reduced to demographics', async (role, template) => {
    const user = actor(role)
    user.accessContext.patient_visibility = ['demographics']
    expect(await open(user, materialize(template))).toHaveTextContent('Denied')
  })
})
