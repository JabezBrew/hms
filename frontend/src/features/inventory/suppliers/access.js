import { canReadStock } from '../stockAccess';
import { userHasCapability } from '@/shared/lib/access';
export const supplierRouteAccess = () => ({ roles: [], capabilities: ['inventory.view'], features: ['inventory'] });
export const canReadSuppliers = user => Boolean(canReadStock(user) && user.accessContext.active_profile
  && userHasCapability(user, 'system.deployment_capabilities.view'));
export const canManageSuppliers = user => canReadSuppliers(user) && userHasCapability(user, 'inventory.manage');
