import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { settingsRoutes } from '../routes'

const session = vi.hoisted(() => ({ user: null }))
vi.mock('@/lib/auth', () => ({ useAuth: () => session }))
vi.mock('@/lib/api/v2/runtime', async importOriginal => ({ ...await importOriginal(), isRustV2ApiMode: () => true }))
vi.mock('./ProfileSettingsPage', () => ({ default: () => <h1>Profile</h1> }))
vi.mock('./PreferencesSettingsPage', () => ({ default: () => <h1>Preferences</h1> }))
vi.mock('./SecuritySettingsPage', () => ({ default: () => <h1>Security</h1> }))
vi.mock('./FacilityServicesPage', () => ({ default: () => <h1>Facility services</h1> }))
vi.mock('../network/NetworkPolicyPage', () => ({ default: () => <h1>Network access</h1> }))
vi.mock('@/features/appointments/series/SeriesAutomationSettingsPage', () => ({ default: () => <h1>Scheduled appointment booking</h1> }))
vi.mock('@/features/nursing/fluid/FluidRulesPage', () => ({ default: () => <h1>Fluid monitoring rules</h1> }))

function openSettings(path = '/settings') {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        {settingsRoutes.map(({ path: route, component: Component, props }) => (
          <Route key={route} path={route} element={<Component {...props} />} />
        ))}
      </Routes>
    </MemoryRouter>
  )
}

const settings = () => within(screen.getByRole('navigation', { name: 'Settings' }))
const personal = ['Profile', 'Security', 'Preferences']

describe('Settings workspace', () => {
  beforeEach(() => {
    session.user = {
      id: 'staff-1', role: 'admin', facilityCode: 'HMS', email: 'synthetic@example.test',
      adminAccess: { capabilities: [] },
      accessContext: { facility_id: 'facility-1', active_profile: 'hospital', features: ['admin', 'appointments', 'nursing'] },
    }
  })

  it.each(['doctor', 'admin', 'pharmacist'])('opens Profile directly with just personal links for %s without grants', async role => {
    session.user.role = role
    openSettings()
    expect(await screen.findByRole('heading', { name: 'Profile' })).toBeVisible()
    expect(settings().getAllByRole('link').map(link => link.textContent)).toEqual(personal)
    expect(settings().getByRole('link', { current: 'page' })).toHaveTextContent('Profile')
    fireEvent.click(settings().getByRole('link', { name: 'Security' }))
    expect(await screen.findByRole('heading', { name: 'Security' })).toBeVisible()
    expect(settings().getByRole('link', { current: 'page' })).toHaveAttribute('href', '/settings/security')
    expect(screen.queryByRole('heading', { name: 'Profile' })).toBeNull()
  })

  it('hides facility controls when the admin service is absent from the current session', async () => {
    session.user.adminAccess.capabilities = ['admin.authority.manage', 'admin.feature_entitlements.manage']
    session.user.accessContext.features = []
    openSettings()
    await screen.findByRole('heading', { name: 'Profile' })
    expect(settings().getAllByRole('link').map(link => link.textContent)).toEqual(personal)
  })

  it('does not promote an authority grant into facility service management', async () => {
    session.user.adminAccess.capabilities = ['admin.authority.manage']
    openSettings('/settings/network-access')
    await screen.findByRole('heading', { name: 'Network access' })
    expect(settings().getAllByRole('link').map(link => link.textContent)).toEqual([
      ...personal, 'Network Access', 'Scheduled Booking', 'Fluid Monitoring',
    ])
  })

  it('offers the services editor independently of policy controls', async () => {
    session.user.adminAccess.capabilities = ['admin.feature_entitlements.manage']
    openSettings('/settings/feature-entitlements#chart-access')
    await screen.findByRole('heading', { name: 'Facility services' })
    expect(settings().getAllByRole('link').map(link => link.textContent)).toEqual([...personal, 'Facility Services'])
  })

  it.each([
    ['profile', 'Profile'],
    ['security', 'Security'],
    ['preferences', 'Preferences'],
    ['feature-entitlements', 'Facility services'],
    ['network-access', 'Network access'],
    ['scheduled-booking', 'Scheduled appointment booking'],
    ['fluid-monitoring', 'Fluid monitoring rules'],
  ])('preserves the selected settings page on a direct /settings/%s visit', async (slug, heading) => {
    session.user.adminAccess.capabilities = ['admin.authority.manage', 'admin.feature_entitlements.manage']
    const path = '/settings/' + slug
    openSettings(path)
    expect(await screen.findByRole('heading', { name: heading })).toBeVisible()
    expect(settings().getByRole('link', { current: 'page' })).toHaveAttribute('href', path)
  })
})
