import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { ADMIN_CAPABILITIES, LEGACY_ADMIN_CAPABILITIES, ROLE_GROUPS } from '@/shared/constants/roles';
import { userHasCapability } from '@/shared/lib/access';

export function organizationRouteAccess() {
  return isRustV2ApiMode() ? { roles: [], capabilities: [ADMIN_CAPABILITIES.AUTHORITY_MANAGE], features: ['admin'] }
    : { roles: ROLE_GROUPS.ADMIN_ONLY, capabilities: [LEGACY_ADMIN_CAPABILITIES.ORGANIZATION_MANAGE] };
}
export const canReadOrganization = user => Boolean(userHasCapability(user, ADMIN_CAPABILITIES.AUTHORITY_MANAGE) && user?.accessContext?.features?.includes('admin'));
