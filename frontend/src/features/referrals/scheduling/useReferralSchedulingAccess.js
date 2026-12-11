import { useContext, useSyncExternalStore } from 'react';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { canManageServices } from '@/features/appointments/services/access';
import { AuthContext } from '@/lib/auth/AuthContext';
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { userHasCapability } from '@/shared/lib/access';
import { requestAuthorizationScope } from '@/shared/lib/authorizationScope';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';

export function useReferralSchedulingAccess() {
  const user = useContext(AuthContext)?.user;
  const network = useReadOnlyMode({ optional: true });
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  const context = user?.accessContext;
  if (!isRustV2ApiMode() || !network?.canRead || !user?.id || !context?.facility_id || !context.active_profile
      || !context.patient_visibility?.includes('demographics')
      || !['patient.demographics.view', 'referral.manage', 'appointment.manage'].every(permission => userHasCapability(user, permission))
      || !['patients', 'referrals', 'appointments'].every(feature => context.features?.includes(feature))) return null;
  const canWrite = network.canWrite() && canManageServices(user);
  const scope = hashQueryValue(JSON.stringify([requestAuthorizationScope(user, transport), canWrite, network.networkDecision?.policy_version]));
  return { scope, canWrite, principal: { id: user.id, facility_id: context.facility_id, active_profile: context.active_profile } };
}
