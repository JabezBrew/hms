import { useContext, useSyncExternalStore } from 'react';
import { useAuth } from '@/lib/auth';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client';
import { networkClockCurrent } from '@/lib/api/v2/networkAccessGuard';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { userHasCapability } from '@/shared/lib/access';
import { authorizationScope } from '@/shared/lib/authorizationScope';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { ChronicleClinicalPermissionsContext } from '../../clinicalPermissions';
import { validHistoryId } from './model';

export function canReadHistory({ user, permissions, network, sessionReady, budget }) {
  return validHistoryId(user?.id) && sessionReady === true && Number.isFinite(budget?.remaining)
    && budget.remaining > 0 && Number.isFinite(budget.localRemaining) && budget.localRemaining > 0 && budget.checking !== true
    && permissions?.can_view_full_clinical === true
    && user?.accessContext?.patient_visibility?.includes('full_clinical') === true
    && ['patients', 'encounters'].every(feature => user?.accessContext?.features?.includes(feature) === true)
    && userHasCapability(user, 'clinical_documentation.view')
    && network?.networkConfirmed === true && network.canRead === true && networkClockCurrent(network.networkDecision);
}
export function useHistoryAccess() {
  const { user, sessionReady, getSessionBudget } = useAuth();
  const permissions = useContext(ChronicleClinicalPermissionsContext);
  const network = useReadOnlyMode({ optional: true });
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  const budget = typeof getSessionBudget === 'function' ? getSessionBudget() : null;
  const canRead = isRustV2ApiMode() && canReadHistory({ user, permissions, network, sessionReady, budget });
  const scope = hashQueryValue(JSON.stringify([authorizationScope(user, transport), canRead, network?.networkDecision?.policy_version]));
  return { canRead, scope };
}
