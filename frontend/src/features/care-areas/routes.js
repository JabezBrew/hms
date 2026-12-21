import { lazy } from 'react';
import { ROUTE_LAYOUTS } from '@/app/routes/routeTypes';
import { ROLE_GROUPS, ROLES } from '@/shared/constants/roles';
import { CARE_AREA_FEATURES } from '@/shared/lib/features';

const CareAreaRedirect = lazy(() => import('./pages/CareAreaRedirect'));

export const careAreaRoutes = Object.entries(CARE_AREA_FEATURES).map(([area, features]) => ({
  path: '/care-areas/' + area,
  component: CareAreaRedirect,
  props: { area },
  roles: area === 'outpatient' ? [ROLES.RECEPTIONIST, ...ROLE_GROUPS.CLINICAL] : ROLE_GROUPS.CLINICAL,
  features,
  layout: ROUTE_LAYOUTS.BARE,
  title: 'My Work | Hospital Management System',
  breadcrumbs: [{ label: 'My Work', path: '/my-work' }],
}));
