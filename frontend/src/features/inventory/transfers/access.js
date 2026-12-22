import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { ROLE_GROUPS } from '@/shared/constants/roles';
import { userHasAnyCapability, userHasCapability } from '@/shared/lib/access';
import { networkClockCurrent } from '@/lib/api/v2/networkAccessGuard';
// Match the existing server list purpose, independently of the narrower form.
export const TRANSFER_READ_CAPABILITIES = Object.freeze(['inventory.view', 'inventory.manage', 'pharmacy.dispense', 'controlled_substance.manage']);
const STOCK_CAPABILITIES = ['inventory.view', 'inventory.manage'];
const LIST_FEATURES = new Set(['inventory', 'pharmacy']);
const features = user => Array.isArray(user?.accessContext?.features) ? user.accessContext.features : [];
export function canReadTransferList(user) {
  if (!user?.id || !user.accessContext?.facility_id) return false;
  if (features(user).includes('inventory') && userHasAnyCapability(user, STOCK_CAPABILITIES)) return true;
  return userHasAnyCapability(user, TRANSFER_READ_CAPABILITIES)
    && features(user).some(feature => LIST_FEATURES.has(feature))
    && Array.isArray(user.accessContext.patient_visibility) && user.accessContext.patient_visibility.includes('demographics');
}
export const canManageTransferLifecycle = (user, network) => canReadTransferList(user)
  && features(user).includes('inventory') && userHasCapability(user, 'inventory.manage')
  && network?.networkConfirmed === true && network.canRead === true && network.isReadOnly === false
  && network.networkDecision?.classification === 'onsite' && networkClockCurrent(network.networkDecision);
// FeatureBasedRoute expresses ALL requirements; the wrapper checks the actual
// Inventory OR Pharmacy list purpose without changing that shared contract.
export const transferRouteAccess = () => isRustV2ApiMode() ? { roles: [], capabilities: TRANSFER_READ_CAPABILITIES } : { roles: ROLE_GROUPS.INVENTORY };
