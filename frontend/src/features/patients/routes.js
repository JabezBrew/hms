import { lazy } from 'react'
import { Navigate } from 'react-router-dom'
import { ROUTE_LAYOUTS } from '@/app/routes/routeTypes'
import { ROLE_GROUPS, ROLES } from '@/shared/constants/roles'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'

const PatientChronicleListPage = lazy(() => import('./pages/PatientChronicleListPage'))
const FindOrRegisterPatientPage = lazy(() => import('./pages/FindOrRegisterPatientPage'))
const PatientPage = lazy(() => import('./pages/PatientPage'))
const PatientDemographicsPage = lazy(() => import('./pages/PatientDemographicsPage'))
const PatientChroniclePage = lazy(() => import('./pages/PatientChroniclePage'))
const PatientEditPage = lazy(() => import('./pages/PatientEditPage'))
const PatientChroniclePrintPage = lazy(() => import('./pages/PatientChroniclePrintPage'))

const PATIENT_PROFILE_ROLES = [ROLES.ADMIN, ...ROLE_GROUPS.CLINICAL, ROLES.RECEPTIONIST, ROLES.BILLING, ROLES.PATIENT]
const PATIENT_CHRONICLE_ROLES = isRustV2ApiMode() ? [] : [ROLES.ADMIN, ...ROLE_GROUPS.CLINICAL]
const PATIENT_CHRONICLE_PRINT_ROLES = [ROLES.ADMIN, ...ROLE_GROUPS.CLINICAL]

export const patientRoutes = [
  {
    path: '/patients',
    component: PatientChronicleListPage,
    roles: ROLE_GROUPS.PATIENT_REGISTRY,
    layout: ROUTE_LAYOUTS.APP,
    title: 'Patients | Hospital Management System',
    breadcrumbs: [{ label: 'Patients', path: '/patients' }],
  },
  {
    path: '/patients/create',
    component: Navigate,
    props: { to: '/patients/find-or-register', replace: true },
    roles: [ROLES.ADMIN, ROLES.RECEPTIONIST],
    layout: ROUTE_LAYOUTS.BARE,
  },
  {
    path: '/patients/find-or-register',
    component: FindOrRegisterPatientPage,
    roles: [ROLES.ADMIN, ROLES.RECEPTIONIST, ...ROLE_GROUPS.CLINICAL],
    layout: ROUTE_LAYOUTS.APP,
    title: 'Find or Register Patient | Hospital Management System',
    breadcrumbs: [
      { label: 'Patients', path: '/patients' },
      { label: 'Find or Register', path: '/patients/find-or-register' },
    ],
  },
  {
    path: '/patients/my-patients',
    component: Navigate,
    props: { to: '/patients?tab=mine', replace: true },
    roles: [ROLES.ADMIN, ...ROLE_GROUPS.MY_PATIENTS],
    layout: ROUTE_LAYOUTS.BARE,
  },
  {
    path: '/patients/:id',
    component: PatientPage,
    roles: ROLE_GROUPS.PATIENT_DETAIL,
    layout: ROUTE_LAYOUTS.APP,
    title: 'Patient | Hospital Management System',
    breadcrumbs: [
      { label: 'Patients', path: '/patients' },
      { label: 'Patient', path: '/patients/:id' },
    ],
  },
  {
    path: '/patients/:id/profile',
    component: PatientDemographicsPage,
    roles: PATIENT_PROFILE_ROLES,
    layout: ROUTE_LAYOUTS.APP,
    title: 'Patient Profile | Hospital Management System',
    breadcrumbs: [
      { label: 'Patients', path: '/patients' },
      { label: 'Patient Profile', path: '/patients/:id/profile' },
    ],
  },
  {
    path: '/patients/:id/chronicle',
    component: PatientChroniclePage,
    roles: PATIENT_CHRONICLE_ROLES,
    // A V2 persona never substitutes for the clinical-read grant. Patient
    // visibility and write checks remain authoritative inside Chronicle.
    ...(isRustV2ApiMode() ? { capabilities: ['clinical_documentation.view'] } : {}),
    features: ['patient_chronicle'],
    layout: ROUTE_LAYOUTS.APP,
    title: 'Patient Chronicle | Hospital Management System',
    breadcrumbs: [
      { label: 'Patients', path: '/patients' },
      { label: 'Patient Chronicle', path: '/patients/:id/chronicle' },
    ],
  },
  {
    path: '/patients/:id/chronicle/print',
    component: PatientChroniclePrintPage,
    roles: PATIENT_CHRONICLE_PRINT_ROLES,
    features: ['patient_chronicle'],
    layout: ROUTE_LAYOUTS.BARE,
    title: 'Patient Chronicle Print | Hospital Management System',
    breadcrumbs: [
      { label: 'Patients', path: '/patients' },
      { label: 'Print Chronicle', path: '/patients/:id/chronicle/print' },
    ],
  },
  {
    path: '/patients/:id/edit',
    component: PatientEditPage,
    roles: [ROLES.ADMIN, ROLES.DOCTOR, ROLES.NURSE],
    layout: ROUTE_LAYOUTS.APP,
    title: 'Edit Patient | Hospital Management System',
    breadcrumbs: [
      { label: 'Patients', path: '/patients' },
      { label: 'Edit Patient', path: '/patients/:id/edit' },
    ],
  },
]
