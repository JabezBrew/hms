import { lazy } from 'react'
import { ROUTE_LAYOUTS } from '@/app/routes/routeTypes'
import { ROLES, ROLE_GROUPS } from '@/shared/constants/roles'

const CareAreaRedirect = lazy(() => import('@/features/care-areas/pages/CareAreaRedirect'))
const ReceptionistDashboard = lazy(() => import('./pages/ReceptionistDashboard'))
const AdminDashboard = lazy(() => import('./pages/AdminDashboard'))
const RoleDashboard = lazy(() => import('./pages/RoleDashboard'))
const MyWorkPage = lazy(() => import('./pages/MyWorkPage'))

const DASHBOARDS_BREADCRUMB = { label: 'Dashboards', path: '/' }

export const dashboardRoutes = [
  {
    path: '/',
    component: RoleDashboard,
    roles: null,
    layout: ROUTE_LAYOUTS.BARE,
    title: 'Dashboard | Hospital Management System',
    breadcrumbs: [DASHBOARDS_BREADCRUMB],
  },
  {
    path: '/my-work',
    component: MyWorkPage,
    roles: ROLE_GROUPS.CLINICAL,
    layout: ROUTE_LAYOUTS.APP,
    title: 'My Work | Hospital Management System',
    breadcrumbs: [{ label: 'My Work', path: '/my-work' }],
  },
  {
    path: '/dashboards/inpatient',
    component: CareAreaRedirect,
    props: { area: 'inpatient' },
    roles: ROLE_GROUPS.CLINICAL,
    features: ['inpatient_admissions'],
    layout: ROUTE_LAYOUTS.BARE,
    title: 'Inpatient Dashboard | Hospital Management System',
    breadcrumbs: [DASHBOARDS_BREADCRUMB, { label: 'Inpatient', path: '/dashboards/inpatient' }],
  },
  {
    path: '/dashboards/reception',
    component: ReceptionistDashboard,
    roles: [ROLES.ADMIN, ROLES.RECEPTIONIST],
    layout: ROUTE_LAYOUTS.BARE,
    title: 'Reception Dashboard | Hospital Management System',
    breadcrumbs: [DASHBOARDS_BREADCRUMB, { label: 'Reception', path: '/dashboards/reception' }],
  },
  {
    path: '/dashboards/admin',
    component: AdminDashboard,
    roles: ROLE_GROUPS.ADMIN_ONLY,
    layout: ROUTE_LAYOUTS.BARE,
    title: 'Admin Dashboard | Hospital Management System',
    breadcrumbs: [DASHBOARDS_BREADCRUMB, { label: 'Admin', path: '/dashboards/admin' }],
  },
]
