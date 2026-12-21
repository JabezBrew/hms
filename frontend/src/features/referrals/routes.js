import { lazy } from 'react'
import { ROUTE_LAYOUTS } from '@/app/routes/routeTypes'
import { ROLES } from '@/shared/constants/roles'

const InboxWorkspace = lazy(() => import('@/features/inbox/pages/InboxWorkspace'))

const REFERRAL_BREADCRUMB = { label: 'Referrals', path: '/referrals/inbox' }

export const referralRoutes = [
  {
    path: '/referrals/inbox',
    component: InboxWorkspace,
    props: { mailbox: 'received' },
    roles: [ROLES.ADMIN, ROLES.DOCTOR, ROLES.NURSE],
    layout: ROUTE_LAYOUTS.APP,
    title: 'Referral Inbox | Hospital Management System',
    breadcrumbs: [REFERRAL_BREADCRUMB, { label: 'Inbox', path: '/referrals/inbox' }],
  },
  {
    path: '/referrals/sent',
    component: InboxWorkspace,
    props: { mailbox: 'sent' },
    roles: [ROLES.ADMIN, ROLES.DOCTOR, ROLES.NURSE],
    layout: ROUTE_LAYOUTS.APP,
    title: 'Sent Referrals | Hospital Management System',
    breadcrumbs: [REFERRAL_BREADCRUMB, { label: 'Sent', path: '/referrals/sent' }],
  },
]
