import { lazy } from 'react'
import { ROUTE_LAYOUTS } from '@/app/routes/routeTypes'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { ADMIN_CAPABILITIES, LEGACY_ADMIN_CAPABILITIES, ROLE_GROUPS } from '@/shared/constants/roles'

const StaffListPage = lazy(() => import('./pages/StaffListPage'))
const StaffCreatePage = lazy(() => import('./pages/StaffCreatePage'))
const StaffDetailPage = lazy(() => import('./pages/StaffDetailPage'))

const STAFF_BREADCRUMB = { label: 'Staff', path: '/staff' }

// The administrative staff list, creation and detail endpoints share the same
// grant. The broader clinician-facing staff picker uses a separate endpoint.
function staffRouteAccess(legacyCapability) {
  return isRustV2ApiMode()
    ? { roles: [], capabilities: [ADMIN_CAPABILITIES.STAFF_MANAGE], features: ['admin'] }
    : { roles: ROLE_GROUPS.ADMIN_ONLY, capabilities: [legacyCapability] }
}

export const staffRoutes = [
  {
    path: '/staff',
    component: StaffListPage,
    ...staffRouteAccess(LEGACY_ADMIN_CAPABILITIES.STAFF_VIEW),
    layout: ROUTE_LAYOUTS.APP,
    title: 'Staff Directory | Hospital Management System',
    breadcrumbs: [STAFF_BREADCRUMB],
  },
  {
    path: '/staff/create',
    component: StaffCreatePage,
    ...staffRouteAccess(LEGACY_ADMIN_CAPABILITIES.ORGANIZATION_MANAGE),
    layout: ROUTE_LAYOUTS.APP,
    title: 'Add Staff | Hospital Management System',
    breadcrumbs: [STAFF_BREADCRUMB, { label: 'New Staff', path: '/staff/create' }],
  },
  {
    path: '/staff/:id',
    component: StaffDetailPage,
    ...staffRouteAccess(LEGACY_ADMIN_CAPABILITIES.STAFF_VIEW),
    layout: ROUTE_LAYOUTS.APP,
    title: 'Staff Profile | Hospital Management System',
    breadcrumbs: [STAFF_BREADCRUMB, { label: 'Staff Profile', path: '/staff/:id' }],
  },
]
