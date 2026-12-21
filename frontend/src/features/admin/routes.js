import { lazy } from 'react'
import { organizationRouteAccess } from './organization/access'
import { rosterPaths, rosterRouteAccess } from './roster/access'
import { ROUTE_LAYOUTS } from '@/app/routes/routeTypes'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { ADMIN_CAPABILITIES, LEGACY_ADMIN_CAPABILITIES, ROLE_GROUPS } from '@/shared/constants/roles'

const AccessGrantsPage = lazy(() => import('./access/AccessGrantsPage'))
const AuditLogsPage = lazy(() => import('./pages/AuditLogsPage'))
const OrganizationPage = lazy(() => import('./organization/OrganizationRoute'))
const UnitTypesPage = lazy(() => import('./pages/organization/UnitTypesPage'))
const RosterRoute = lazy(() => import('./roster/RosterRoute'))

const ADMIN_BREADCRUMB = { label: 'Admin', path: '/admin/organization' }
const ORG_BREADCRUMB = { label: 'Organization', path: '/admin/organization' }

export const adminRoutes = [
  {
    path: '/admin/access-grants', component: AccessGrantsPage,
    roles: [], capabilities: [ADMIN_CAPABILITIES.AUTHORITY_MANAGE], features: ['admin'],
    layout: ROUTE_LAYOUTS.APP,
    title: 'Access Grants | Hospital Management System',
    breadcrumbs: [ADMIN_BREADCRUMB, { label: 'Access grants', path: '/admin/access-grants' }],
  },
  {
    path: '/admin/audit-logs',
    component: AuditLogsPage,
    ...(isRustV2ApiMode()
      ? { roles: [], capabilities: [ADMIN_CAPABILITIES.AUTHORITY_MANAGE] }
      : { roles: ROLE_GROUPS.ADMIN_ONLY, capabilities: [LEGACY_ADMIN_CAPABILITIES.AUDIT_VIEW] }),
    features: ['audit'],
    layout: ROUTE_LAYOUTS.APP,
    title: 'Audit Logs | Hospital Management System',
    breadcrumbs: [ADMIN_BREADCRUMB, { label: 'Audit Logs', path: '/admin/audit-logs' }],
  },
  {
    path: '/admin/organization',
    component: OrganizationPage,
    ...organizationRouteAccess(),
    layout: ROUTE_LAYOUTS.APP,
    title: 'Organization | Hospital Management System',
    breadcrumbs: [ADMIN_BREADCRUMB, ORG_BREADCRUMB],
  },
  {
    path: '/admin/organization/unit-types',
    component: UnitTypesPage,
    ...organizationRouteAccess(),
    layout: ROUTE_LAYOUTS.APP,
    title: 'Unit Types | Hospital Management System',
    breadcrumbs: [ADMIN_BREADCRUMB, ORG_BREADCRUMB, { label: 'Unit Types', path: '/admin/organization/unit-types' }],
  },
  {
    path: rosterPaths.duty,
    component: RosterRoute,
    props: { mode: 'duty' },
    ...rosterRouteAccess('duty'),
    layout: ROUTE_LAYOUTS.APP,
    title: 'Duty Roster | Hospital Management System',
    breadcrumbs: [ADMIN_BREADCRUMB, ORG_BREADCRUMB, { label: 'Duty Roster', path: '/admin/organization/duty-roster' }],
  },
  {
    path: rosterPaths.setup,
    component: RosterRoute,
    props: { mode: 'setup' },
    ...rosterRouteAccess('setup'),
    layout: ROUTE_LAYOUTS.APP,
    title: 'Roster Setup | Hospital Management System',
    breadcrumbs: [ADMIN_BREADCRUMB, ORG_BREADCRUMB, { label: 'Roster Setup', path: '/admin/organization/roster-setup' }],
  },
  {
    path: rosterPaths.builder,
    component: RosterRoute,
    props: { mode: 'builder' },
    ...rosterRouteAccess('builder'),
    layout: ROUTE_LAYOUTS.APP,
    title: 'Roster Builder | Hospital Management System',
    breadcrumbs: [ADMIN_BREADCRUMB, ORG_BREADCRUMB, { label: 'Roster Builder', path: '/admin/organization/roster-builder' }],
  },
]
