import { canReadStock } from '../stockAccess';
import { userHasCapability } from '@/shared/lib/access';
export const catalogRouteAccess = () => ({ roles: [], capabilities: ['inventory.view'], features: ['inventory'] });
export const canReadCatalog = canReadStock;
// This is UI availability; backend command permission remains its independent
// InventoryManage policy. The normal deployment-capability read grants no role.
export const canManageCatalog = user => canReadCatalog(user) && userHasCapability(user, 'inventory.manage');
