import { lazy } from 'react'
import { ROUTE_LAYOUTS } from '@/app/routes/routeTypes'
import { isRustV2ApiMode } from '@/lib/api/v2/runtime'
import { ROLES } from '@/shared/constants/roles'
import { NOTE_TEMPLATE_CATALOG_PATH, noteTemplateCatalogRouteAccess } from './templateAccess'

const CreateClinicalNotePage = lazy(() => import('./pages/CreateClinicalNotePage'))
const TemplateListPage = lazy(() => isRustV2ApiMode()
  ? import('./pages/RustTemplateCatalogPage')
  : import('./pages/TemplateListPage'))

const CLINICAL_NOTES_BREADCRUMB = { label: 'Clinical Notes', path: NOTE_TEMPLATE_CATALOG_PATH }

export const clinicalNotesRoutes = [
  {
    path: '/encounters/:id/clinical-notes',
    component: CreateClinicalNotePage,
    roles: [ROLES.ADMIN, ROLES.DOCTOR, ROLES.NURSE],
    features: ['clinical_notes', 'outpatient_encounters'],
    layout: ROUTE_LAYOUTS.APP,
    title: 'Clinical Note | Hospital Management System',
    breadcrumbs: [CLINICAL_NOTES_BREADCRUMB, { label: 'New Note', path: '/encounters/:id/clinical-notes' }],
  },
  {
    path: NOTE_TEMPLATE_CATALOG_PATH,
    component: TemplateListPage,
    ...noteTemplateCatalogRouteAccess(),
    layout: ROUTE_LAYOUTS.APP,
    title: 'Clinical Note Templates | Hospital Management System',
    breadcrumbs: [CLINICAL_NOTES_BREADCRUMB, { label: 'Templates', path: NOTE_TEMPLATE_CATALOG_PATH }],
  },
]
