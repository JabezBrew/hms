import { lazy } from 'react'
import { ROUTE_LAYOUTS } from '@/app/routes/routeTypes'
import { ADMIN_CAPABILITIES, ROLE_GROUPS } from '@/shared/constants/roles'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import SettingsWorkspace from './pages/SettingsWorkspace'

const rust = isRustV2ApiMode()
const root = { label: 'Settings', path: '/settings' }
const profile = { label: 'Profile', href: '/settings/profile', page: lazy(() => import('./pages/ProfileSettingsPage')) }
const facilityAdmin = { roles: [], capabilities: [ADMIN_CAPABILITIES.AUTHORITY_MANAGE], rustOnly: true }

const tabs = [
  profile,
  { label: 'Security', href: '/settings/security', page: lazy(() => import('./pages/SecuritySettingsPage')) },
  { label: 'Preferences', href: '/settings/preferences', page: lazy(() => import('./pages/PreferencesSettingsPage')) },
  {
    label: rust ? 'Facility Services' : 'Feature Entitlements',
    href: '/settings/feature-entitlements',
    page: lazy(() => rust ? import('./pages/FacilityServicesPage') : import('./pages/FeatureEntitlementsPage')),
    roles: rust ? [] : ROLE_GROUPS.ADMIN_ONLY,
    capabilities: [ADMIN_CAPABILITIES.FEATURE_ENTITLEMENTS_MANAGE],
  },
  { ...facilityAdmin, label: 'Network Access', href: '/settings/network-access', page: lazy(() => import('./network/NetworkPolicyPage')) },
  { ...facilityAdmin, label: 'Scheduled Booking', href: '/settings/scheduled-booking', page: lazy(() => import('@/features/appointments/series/SeriesAutomationSettingsPage')) },
  { ...facilityAdmin, label: 'Fluid Monitoring', href: '/settings/fluid-monitoring', page: lazy(() => import('@/features/nursing/fluid/FluidRulesPage')) },
]

function settingsRoute(tab, path = tab.href) {
  return {
    path,
    component: SettingsWorkspace,
    props: { tabs, selected: tab },
    roles: tab.roles ?? null,
    capabilities: tab.capabilities,
    layout: ROUTE_LAYOUTS.APP,
    title: `${path === root.path ? root.label : tab.label} | Hospital Management System`,
    breadcrumbs: path === root.path ? [root] : [root, { label: tab.label, path }],
  }
}

// Both the account menu and a bookmarked profile URL open the editor directly.
export const settingsRoutes = [settingsRoute(profile, root.path), ...tabs.map(tab => settingsRoute(tab))]
