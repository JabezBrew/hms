import { canReadStock } from '../stockAccess';
import { userHasCapability } from '@/shared/lib/access';
export const categoryRouteAccess = () => ({ roles: [], capabilities: ['inventory.view'], features: ['inventory'] });
export const canReadCategories = user => Boolean(canReadStock(user) && user.accessContext.active_profile
  && userHasCapability(user, 'system.deployment_capabilities.view'));
export const canManageCategories = user => canReadCategories(user) && userHasCapability(user, 'inventory.manage');
