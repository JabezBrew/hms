import { useSyncExternalStore } from 'react';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { useAuth } from '@/lib/auth/AuthContext';
import { userHasCapability } from '@/shared/lib/access';
import { requestAuthorizationScope } from '@/shared/lib/authorizationScope';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';

export function canUsePatientConsent(user) {
  const access = user?.accessContext;
  return Boolean(isRustV2ApiMode() && user?.id && access?.facility_id && access.active_profile
    && access.features?.includes('patients') && access.patient_visibility?.includes('demographics')
    && userHasCapability(user, 'patient.demographics.view') && userHasCapability(user, 'consent.manage'));
}

export function usePatientConsentAccess() {
  const { user } = useAuth();
  const network = useReadOnlyMode({ optional: true });
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  if (!canUsePatientConsent(user) || !network?.canRead) return null;
  const { facility_id, active_profile } = user.accessContext;
  return {
    scope: hashQueryValue(JSON.stringify([
      requestAuthorizationScope(user, transport),
      network.networkDecision?.policy_version,
    ])),
    isWriteAllowed: network.canWrite,
    principal: { id: user.id, facility_id, active_profile },
  };
}
