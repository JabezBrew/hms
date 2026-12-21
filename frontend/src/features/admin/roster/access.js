import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { LEGACY_ADMIN_CAPABILITIES, ROLES } from '@/shared/constants/roles';

export const ROSTER_FEATURE = 'department_rosters';
export const rosterPaths = {
  duty: '/admin/organization/duty-roster',
  setup: '/admin/organization/roster-setup',
  builder: '/admin/organization/roster-builder',
};

export function rosterRouteAccess(mode) {
  const manage = mode !== 'duty';
  return isRustV2ApiMode()
    ? { roles: [], features: [] }
    : {
      roles: [ROLES.ADMIN, ROLES.HEAD_NURSE],
      capabilities: [manage ? LEGACY_ADMIN_CAPABILITIES.ROSTER_MANAGE : LEGACY_ADMIN_CAPABILITIES.ROSTER_VIEW],
      features: [ROSTER_FEATURE],
    };
}

// Scoped roster authorities are resolved by the units endpoint under the
// requested audience. The client's flat capability list omits scoped grants.
export function hasRosterFeature(user) {
  const context = user?.accessContext;
  return Boolean(user?.id && context?.facility_id && context.active_profile
    && context.features?.includes(ROSTER_FEATURE));
}
