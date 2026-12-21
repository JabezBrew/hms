import { ROLE_GROUPS, ROLES } from '@/shared/constants/roles';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { canAccessPath } from '@/shared/lib/workspaceAccess';

// Use the same clinical proof for registry selection, identity matches and
// direct aliases. A workspace preference alone cannot authorize a chart.
export function patientAliasOpensChronicle(user) {
  return isRustV2ApiMode()
    ? canAccessPath(user, '/patients/:id/chronicle')
    : user?.role === ROLES.ADMIN || ROLE_GROUPS.CLINICAL.includes(user?.role);
}
