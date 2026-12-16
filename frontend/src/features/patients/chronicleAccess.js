import { ROLE_GROUPS, ROLES } from '@/shared/constants/roles';

// The role-dependent /patients/:id redirect and directory are narrower
// than the explicit /patients/:id/chronicle route for mixed-role users.
export function patientAliasOpensChronicle(user) {
  return user?.role === ROLES.ADMIN || ROLE_GROUPS.CLINICAL.includes(user?.role);
}
