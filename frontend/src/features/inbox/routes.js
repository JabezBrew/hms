import { lazy } from 'react'
import { ROUTE_LAYOUTS } from '@/app/routes/routeTypes'
import { ROLES } from '@/shared/constants/roles'

const InboxWorkspace = lazy(() => import('./pages/InboxWorkspace'))

export const inboxRoutes = [
  {
    path: '/inbox',
    component: InboxWorkspace,
    roles: [
      ROLES.ADMIN,
      ROLES.DOCTOR,
      ROLES.NURSE,
      ROLES.INPATIENT_DOCTOR,
      ROLES.PRACTITIONER,
      ROLES.PHYSICIAN,
    ],
    capabilities: ['admission.manage'],
    layout: ROUTE_LAYOUTS.APP,
    title: 'Inbox | Hospital Management System',
    breadcrumbs: [{ label: 'Inbox', path: '/inbox' }],
  },
]
