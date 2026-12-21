import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { FeatureBasedRoute } from '../FeatureBasedRoute'
import { AuthContext } from '@/lib/auth/AuthContext'

vi.mock('@/hooks/useSystemQueries', () => ({
  useSystemCapabilities: vi.fn(),
}))

import { useSystemCapabilities } from '@/hooks/useSystemQueries'

function renderProtectedRoute(ui) {
  return render(
    <MemoryRouter initialEntries={['/protected']}>
      <Routes>
        <Route path="/protected" element={ui} />
        <Route path="/feature-unavailable" element={<div>Feature Unavailable</div>} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('FeatureBasedRoute', () => {
  beforeEach(() => {
    useSystemCapabilities.mockReset()
    useSystemCapabilities.mockReturnValue({
      data: undefined,
      isLoading: false,
      isPending: false,
    })
  })

  it('renders ungated children without waiting on capabilities', () => {
    renderProtectedRoute(
      <FeatureBasedRoute>
        <div>Open Content</div>
      </FeatureBasedRoute>,
    )

    expect(useSystemCapabilities).toHaveBeenCalledWith({ enabled: false })
    expect(screen.getByText('Open Content')).toBeInTheDocument()
  })

  it('shows a loader instead of gated content while capabilities load', () => {
    useSystemCapabilities.mockReturnValue({
      data: undefined,
      isLoading: true,
      isPending: true,
    })

    renderProtectedRoute(
      <FeatureBasedRoute features={['billing']}>
        <div>Billing Content</div>
      </FeatureBasedRoute>,
    )

    expect(screen.getByText('Loading')).toBeInTheDocument()
    expect(screen.queryByText('Billing Content')).not.toBeInTheDocument()
  })

  it('renders gated children only when every feature is explicitly enabled', () => {
    useSystemCapabilities.mockReturnValue({
      data: { features: { billing: true, discharge_workflows: true } },
      isLoading: false,
      isPending: false,
    })

    renderProtectedRoute(
      <FeatureBasedRoute features={['billing', 'discharge_workflows']}>
        <div>Billing Content</div>
      </FeatureBasedRoute>,
    )

    expect(screen.getByText('Billing Content')).toBeInTheDocument()
  })

  it('redirects when any required feature is disabled', () => {
    useSystemCapabilities.mockReturnValue({
      data: { features: { billing: true, discharge_workflows: false } },
      isLoading: false,
      isPending: false,
    })

    renderProtectedRoute(
      <FeatureBasedRoute features={['billing', 'discharge_workflows']}>
        <div>Billing Content</div>
      </FeatureBasedRoute>,
    )

    expect(screen.getByText('Feature Unavailable')).toBeInTheDocument()
    expect(screen.queryByText('Billing Content')).not.toBeInTheDocument()
  })

  it('fails closed when loaded capabilities omit the feature map', () => {
    useSystemCapabilities.mockReturnValue({
      data: { capabilities: { billing: true } },
      isLoading: false,
      isPending: false,
    })

    renderProtectedRoute(
      <FeatureBasedRoute features={['billing']}>
        <div>Billing Content</div>
      </FeatureBasedRoute>,
    )

    expect(screen.getByText('Feature Unavailable')).toBeInTheDocument()
    expect(screen.queryByText('Billing Content')).not.toBeInTheDocument()
  })

  it.each([
    ['emergency', false, ['emergency'], ['nursing.task.manage'], false],
    ['emergency', true, ['nursing'], ['nursing.task.manage'], false],
    ['emergency', true, ['emergency'], ['nursing.task.manage'], true],
    ['outpatient', true, ['appointments'], ['appointment.view'], false],
    ['outpatient', true, ['appointments'], ['appointment.view', 'appointment.manage'], true],
    ['inpatient', true, ['wards', 'admissions'], ['ward.view'], false],
    ['inpatient', true, ['wards', 'admissions'], ['ward.view', 'admission.manage'], true],
  ])('checks staff and facility access for direct %s intake (%s, %j, %j)', (area, enabled, features, permissions, allowed) => {
    const previous = window.__HMS_RUNTIME_CONFIG__
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    try {
      useSystemCapabilities.mockReturnValue({ data: { features: {
        patient_registration: true, emergency_encounters: enabled, outpatient_encounters: true,
        ward_task_board: true, patient_chronicle: true, wards: true, inpatient_admissions: true, nursing_workflows: true,
      } } })
      const user = {
        adminAccess: { capabilities: ['patient.demographics.view', ...permissions] },
        accessContext: { features, patient_visibility: ['demographics'] },
      }
      render(
        <AuthContext.Provider value={{ user }}>
          <MemoryRouter initialEntries={[`/patients/find-or-register?intent=${area}`]}>
            <Routes>
              <Route path="/patients/find-or-register" element={<FeatureBasedRoute features={['patient_registration']}>Intake</FeatureBasedRoute>} />
              <Route path="/feature-unavailable" element={<div>Unavailable</div>} />
            </Routes>
          </MemoryRouter>
        </AuthContext.Provider>,
      )
      expect(screen.getByText(allowed ? 'Intake' : 'Unavailable')).toBeInTheDocument()
    } finally {
      window.__HMS_RUNTIME_CONFIG__ = previous
    }
  })

  it.each([
    ['/care-areas/outpatient', 'appointments', 'appointment.view'],
    ['/clinics/example/waiting-room', 'appointments', 'appointment.view'],
    ['/ward-board', 'wards', 'ward.view'],
    ['/wards/example/board/', 'wards', 'ward.view'],
    ['/triage', 'emergency', 'nursing.task.manage'],
    ['/care-areas/emergency', 'emergency', 'nursing.task.manage'],
    ['/referrals/inbox', 'referrals', 'referral.manage'],
  ])('checks the active staff grant before entering %s', (path, feature, permission) => {
    const previous = window.__HMS_RUNTIME_CONFIG__
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
    try {
      useSystemCapabilities.mockReturnValue({ data: { features: { [feature]: true } } })
      const user = {
        adminAccess: { capabilities: ['patient.demographics.view', permission] },
        accessContext: { features: [feature], patient_visibility: ['demographics'] },
      }
      const tree = actor => (
        <AuthContext.Provider value={{ user: actor }}>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path={path} element={<FeatureBasedRoute features={[feature]}>Queue</FeatureBasedRoute>} />
              <Route path="/feature-unavailable" element={<div>Unavailable</div>} />
            </Routes>
          </MemoryRouter>
        </AuthContext.Provider>
      )
      const view = render(tree(user))
      expect(screen.getByText('Queue')).toBeInTheDocument()
      view.rerender(tree({ ...user, adminAccess: { capabilities: ['patient.demographics.view'] } }))
      expect(screen.getByText('Unavailable')).toBeInTheDocument()
      expect(screen.queryByText('Queue')).not.toBeInTheDocument()
    } finally {
      window.__HMS_RUNTIME_CONFIG__ = previous
    }
  })
})

it.each([
  ['pharmacy', { inventory: false, pharmacy: true }, 'Transfers'],
  ['inventory', { inventory: true, pharmacy: false }, 'Transfers'],
  ['inventory', { inventory: false, pharmacy: true }, 'Unavailable'],
  ['pharmacy', { inventory: false, pharmacy: false }, 'Unavailable'],
])('requires a shared active transfer service for %s with %j', (service, features, expected) => {
  const previous = window.__HMS_RUNTIME_CONFIG__
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' }
  try {
    const user = {
      adminAccess: { capabilities: ['system.deployment_capabilities.view'] },
      accessContext: { features: [service] },
    }
    useSystemCapabilities.mockReturnValue({ data: { features } })
    render(
      <AuthContext.Provider value={{ user }}>
        <MemoryRouter initialEntries={['/inventory/transfers']}>
          <Routes>
            <Route path="/inventory/transfers" element={<FeatureBasedRoute>Transfers</FeatureBasedRoute>} />
            <Route path="/feature-unavailable" element={<div>Unavailable</div>} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    )
    expect(screen.getByText(expected)).toBeInTheDocument()
  } finally {
    window.__HMS_RUNTIME_CONFIG__ = previous
  }
})
