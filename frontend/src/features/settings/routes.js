import { lazy } from 'react'
import { ROUTE_LAYOUTS, SIDEBARS } from '@/app/routes/routeTypes'
import { ADMIN_CAPABILITIES, ROLE_GROUPS } from '@/shared/constants/roles'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'

const SettingsHubPage = lazy(() => import('./pages/SettingsHubPage'))
const ProfileSettingsPage = lazy(() => import('./pages/ProfileSettingsPage'))
const SecuritySettingsPage = lazy(() => import('./pages/SecuritySettingsPage'))
const PreferencesSettingsPage = lazy(() => import('./pages/PreferencesSettingsPage'))
const facilityServices = isRustV2ApiMode()
const servicesTitle = facilityServices ? 'Facility services' : 'Feature Entitlements'
const FeatureEntitlementsPage = lazy(() => facilityServices
  ? import('./pages/FacilityServicesPage')
  : import('./pages/FeatureEntitlementsPage'))
const NetworkPolicyPage = lazy(() => import('./network/NetworkPolicyPage'))
const SeriesAutomationSettingsPage = lazy(() => import('@/features/appointments/series/SeriesAutomationSettingsPage'))

const FluidRulesPage = lazy(() => import('@/features/nursing/fluid/FluidRulesPage'))

const SETTINGS_BREADCRUMB = { label: 'Settings', path: '/settings' }

export const settingsRoutes = [
  { path: '/settings/scheduled-booking', component: SeriesAutomationSettingsPage, roles: [], capabilities: ['admin.authority.manage'], layout: ROUTE_LAYOUTS.APP, sidebar: SIDEBARS.SETTINGS, title: 'Scheduled appointment booking | HMS', breadcrumbs: [SETTINGS_BREADCRUMB, { label: 'Scheduled appointment booking' }] },
  { path: '/settings/network-access', component: NetworkPolicyPage, roles: ROLE_GROUPS.ADMIN_ONLY, capabilities: ['admin.authority.manage'], layout: ROUTE_LAYOUTS.APP, sidebar: SIDEBARS.SETTINGS, title: 'Network access | HMS', breadcrumbs: [SETTINGS_BREADCRUMB, { label: 'Network access' }] },
  { path: '/settings/fluid-monitoring', component: FluidRulesPage, roles: ROLE_GROUPS.ADMIN_ONLY, capabilities: ['admin.authority.manage'], layout: ROUTE_LAYOUTS.APP, sidebar: SIDEBARS.SETTINGS, title: 'Fluid monitoring rules | HMS', breadcrumbs: [SETTINGS_BREADCRUMB, { label: 'Fluid monitoring' }] },
  {
    path: '/settings',
    component: SettingsHubPage,
    roles: null,
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.SETTINGS,
    title: 'Settings | Hospital Management System',
    breadcrumbs: [SETTINGS_BREADCRUMB],
  },
  {
    path: '/settings/profile',
    component: ProfileSettingsPage,
    roles: null,
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.SETTINGS,
    title: 'Profile Settings | Hospital Management System',
    breadcrumbs: [SETTINGS_BREADCRUMB, { label: 'Profile', path: '/settings/profile' }],
  },
  {
    path: '/settings/security',
    component: SecuritySettingsPage,
    roles: null,
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.SETTINGS,
    title: 'Security Settings | Hospital Management System',
    breadcrumbs: [SETTINGS_BREADCRUMB, { label: 'Security', path: '/settings/security' }],
  },
  {
    path: '/settings/preferences',
    component: PreferencesSettingsPage,
    roles: null,
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.SETTINGS,
    title: 'Preferences | Hospital Management System',
    breadcrumbs: [SETTINGS_BREADCRUMB, { label: 'Preferences', path: '/settings/preferences' }],
  },
  {
    path: '/settings/feature-entitlements',
    component: FeatureEntitlementsPage,
    roles: facilityServices ? [] : ROLE_GROUPS.ADMIN_ONLY,
    capabilities: [ADMIN_CAPABILITIES.FEATURE_ENTITLEMENTS_MANAGE],
    layout: ROUTE_LAYOUTS.APP,
    sidebar: SIDEBARS.SETTINGS,
    title: `${servicesTitle} | Hospital Management System`,
    breadcrumbs: [SETTINGS_BREADCRUMB, { label: servicesTitle, path: '/settings/feature-entitlements' }],
  },
]
