import { lazy } from 'react'
import { ROUTE_LAYOUTS } from '@/app/routes/routeTypes'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { bookableServiceRouteAccess } from './services/access'
import { ROLE_GROUPS } from '@/shared/constants/roles'
import { schedulingPaths } from './access'
import AppointmentRoute from './AppointmentRoute'

const AppointmentsPage = lazy(() => import('./pages/AppointmentsPage'))
const AppointmentCreatePage = lazy(() => import('./pages/AppointmentCreatePage'))
const AppointmentDetailPage = lazy(() => import('./pages/AppointmentDetailPage'))
const AppointmentEditPage = lazy(() => import('./pages/AppointmentEditPage'))
const PractitionerAvailabilityPage = lazy(() => import('./pages/PractitionerAvailabilityPage'))
const ScheduleSlotsPage = lazy(() => import('./pages/ScheduleSlotsPage'))
const AppointmentSeriesPage = lazy(() => import('./series/AppointmentSeriesPage'))

const BookableServiceRoute = lazy(() => import('./services/BookableServiceRoute'))

function appointmentPage(page, requiresManage = false) {
  return {
    component: AppointmentRoute,
    props: { page, requiresManage },
    // The legacy role list is also used by the static page index. AppointmentRoute
    // checks the full current authority before it mounts a Rust page.
    roles: ROLE_GROUPS.APPOINTMENTS,
    capabilities: isRustV2ApiMode() ? ['appointment.view'] : [],
  }
}

export const appointmentRoutes = [
  {
    path: '/appointments/services',
    component: BookableServiceRoute,
    ...bookableServiceRouteAccess(),
    layout: ROUTE_LAYOUTS.APP,
    title: 'Bookable services | Hospital Management System',
    breadcrumbs: [{ label: 'Schedule', path: '/appointments' }, { label: 'Services', path: '/appointments/services' }],
  },
  {
    path: schedulingPaths.list,
    ...appointmentPage(AppointmentsPage),
    layout: ROUTE_LAYOUTS.APP,
    title: 'Schedule | Hospital Management System',
    breadcrumbs: [{ label: 'Schedule', path: '/appointments' }],
  },
  {
    path: schedulingPaths.create,
    ...appointmentPage(AppointmentCreatePage, true),
    layout: ROUTE_LAYOUTS.APP,
    title: 'New Appointment | Hospital Management System',
    breadcrumbs: [
      { label: 'Schedule', path: '/appointments' },
      { label: 'New Appointment', path: '/appointments/create' },
    ],
  },
  {
    path: schedulingPaths.createAlias,
    ...appointmentPage(AppointmentCreatePage, true),
    layout: ROUTE_LAYOUTS.APP,
    title: 'New Appointment | Hospital Management System',
    breadcrumbs: [
      { label: 'Schedule', path: '/appointments' },
      { label: 'New Appointment', path: '/appointments/new' },
    ],
  },
  {
    path: schedulingPaths.series,
    ...appointmentPage(AppointmentSeriesPage),
    layout: ROUTE_LAYOUTS.APP,
    title: 'Appointment Group | Hospital Management System',
    breadcrumbs: [{ label: 'Schedule', path: '/appointments' }, { label: 'Appointment group' }],
  },
  {
    path: schedulingPaths.detail,
    ...appointmentPage(AppointmentDetailPage),
    layout: ROUTE_LAYOUTS.APP,
    title: 'Appointment Details | Hospital Management System',
    breadcrumbs: [
      { label: 'Schedule', path: '/appointments' },
      { label: 'Appointment', path: '/appointments/:id' },
    ],
  },
  {
    path: schedulingPaths.edit,
    ...appointmentPage(AppointmentEditPage, true),
    layout: ROUTE_LAYOUTS.APP,
    title: 'Edit Appointment | Hospital Management System',
    breadcrumbs: [
      { label: 'Schedule', path: '/appointments' },
      { label: 'Edit Appointment', path: '/appointments/:id/edit' },
    ],
  },
  {
    path: '/practitioner-availability',
    component: PractitionerAvailabilityPage,
    roles: ROLE_GROUPS.PRACTITIONER_AVAILABILITY,
    layout: ROUTE_LAYOUTS.APP,
    title: 'Practitioner Availability | Hospital Management System',
    breadcrumbs: [{ label: 'Availability', path: '/practitioner-availability' }],
  },
  {
    path: '/schedules/:id/slots',
    component: ScheduleSlotsPage,
    roles: ROLE_GROUPS.APPOINTMENTS,
    layout: ROUTE_LAYOUTS.APP,
    title: 'Schedule Slots | Hospital Management System',
    breadcrumbs: [
      { label: 'Availability', path: '/practitioner-availability' },
      { label: 'Schedule Slots', path: '/schedules/:id/slots' },
    ],
  },
]
