import { Suspense } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { HelmetProvider } from 'react-helmet-async'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { renderRoutes } from '@/app/routes/renderRoutes'
import { ROUTE_LAYOUTS } from '@/app/routes/routeTypes'
import { BreadcrumbProvider } from '@/components/layout/PageBreadcrumb'
import { careAreaRoutes } from '@/features/care-areas/routes'
import { AuthContext } from '@/lib/auth/AuthContext'
import FeatureUnavailablePage from '@/pages/FeatureUnavailablePage'
import { dashboardRoutes } from '../routes'

vi.mock('@/hooks/useSystemQueries', () => ({
  useSystemCapabilities: () => deployment,
}))
vi.mock('./InpatientDoctorDashboard', () => ({
  default: () => <h1>Legacy inpatient dashboard</h1>,
}))

const alias = dashboardRoutes.find(({ path }) => path === '/dashboards/inpatient')
const target = careAreaRoutes.find(({ path }) => path === '/care-areas/inpatient')
const wardPermissions = ['ward.view', 'patient.demographics.view']
const runtime = window.__HMS_RUNTIME_CONFIG__
let deployment

beforeEach(() => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
  deployment = {
    data: { features: Object.fromEntries(target.features.map((feature) => [feature, true])) },
    admissionDenied: false,
  }
})
afterEach(() => {
  window.__HMS_RUNTIME_CONFIG__ = runtime
})

function mount({ role = 'doctor', capabilities = wardPermissions, features = ['wards'], visibility = ['demographics'] } = {}) {
  const user = {
    role,
    adminAccess: { capabilities },
    accessContext: { features, patient_visibility: visibility },
  }
  return render(
    <AuthContext.Provider value={{ user, isAuthenticated: true }}>
      <HelmetProvider>
        <MemoryRouter initialEntries={[alias.path]}>
          <BreadcrumbProvider>
            <Suspense>
              <Routes>
                {renderRoutes([alias, {
                  ...target,
                  component: () => <h1>Inpatient care area</h1>,
                  layout: ROUTE_LAYOUTS.BARE,
                }])}
                <Route path="/my-work" element={<h1>My Work</h1>} />
                <Route path="/unauthorized" element={<h1>Access Denied</h1>} />
                <Route path="/feature-unavailable" element={<FeatureUnavailablePage />} />
              </Routes>
            </Suspense>
          </BreadcrumbProvider>
        </MemoryRouter>
      </HelmetProvider>
    </AuthContext.Provider>,
  )
}

it.each(['doctor', 'admin'])('opens the guarded inpatient care area for a qualified Rust %s', async (role) => {
  mount({ role })
  expect(await screen.findByRole('heading', { name: 'Inpatient care area' })).toBeVisible()
})

it.each([
  { capabilities: ['patient.demographics.view'] },
  { capabilities: ['ward.view'] },
  { features: [] },
  { visibility: [] },
])('sends a doctor without the current ward read scope to My Work (%j)', async (scope) => {
  mount(scope)
  expect(await screen.findByRole('heading', { name: 'My Work' })).toBeVisible()
})

it('uses My Work when the old module is enabled and the inpatient care area is unavailable', async () => {
  deployment.data.features.ward_task_board = false
  mount()
  expect(await screen.findByRole('heading', { name: 'My Work' })).toBeVisible()
})

it('preserves role denial on the old URL even with ward authority', async () => {
  mount({ role: 'nurse' })
  expect(await screen.findByRole('heading', { name: 'Access Denied' })).toBeVisible()
})

it('returns a Rust doctor to My Work if the old route is feature-disabled', async () => {
  deployment.data.features.inpatient_admissions = false
  mount()
  await screen.findByRole('heading', { name: 'Feature Unavailable' })
  fireEvent.click(screen.getByRole('button', { name: 'Go to Dashboard' }))
  expect(await screen.findByRole('heading', { name: 'My Work' })).toBeVisible()
})

it('retains the legacy inpatient dashboard route in Django', async () => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' }
  mount({ capabilities: [], features: [], visibility: [] })
  expect(await screen.findByRole('heading', { name: 'Legacy inpatient dashboard' })).toBeVisible()
})
