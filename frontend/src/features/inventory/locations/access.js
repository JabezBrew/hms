import { canReadStock } from '../stockAccess';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { ROLE_GROUPS } from '@/shared/constants/roles';
import { userHasCapability } from '@/shared/lib/access';
export const storageLocationRouteAccess = () => isRustV2ApiMode() ? { roles: [], capabilities: ['inventory.view'], features: ['inventory'] } : { roles: ROLE_GROUPS.INVENTORY };
export const canReadLocations = canReadStock;
export const canManageLocations = user => canReadLocations(user) && userHasCapability(user, 'inventory.manage');
