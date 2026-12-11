import { useContext } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { useV2TransportScope } from '@/features/settings/network/hooks';
import { AuthContext } from '@/lib/auth/AuthContext';
import { currentConfirmedNetworkDecision } from '@/lib/api/v2/networkAccessGuard';
import { userHasCapability } from '@/shared/lib/access';
import { authorizationIdentity, requestAuthorizationScope } from '@/shared/lib/authorizationScope';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { createKeyFactory } from '@/shared/lib/queryKeys';
import { insuranceLifecycleApi } from '../api/insuranceLifecycle';

export const insuranceLifecycleKeys = createKeyFactory('insuranceLifecycle');

export function useInsuranceDirectory(access, kind, filters) {
  return useQuery({
    queryKey: insuranceLifecycleKeys.list({ scope: access.scope, kind, ...filters }),
    queryFn: async ({ signal }) => {
      access.assertCurrent();
      const result = await insuranceLifecycleApi.directory(kind, filters, signal);
      access.assertCurrent();
      return result;
    },
    enabled: access.canRead,
    gcTime: 0,
    retry: false,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
  });
}

export function useInsuranceLifecycleAccess() {
  return useBillingConfigurationAccess();
}

export function useBillingConfigurationAccess() {
  const auth = useContext(AuthContext);
  const user = auth?.user;
  const network = useReadOnlyMode({ optional: true });
  const transport = useV2TransportScope();
  const scope = requestAuthorizationScope(user, transport);
  const identity = authorizationIdentity(user);
  const canRead = Boolean(isRustV2ApiMode() && user?.id && auth.sessionReady !== false
    && network?.canRead && userHasCapability(user, 'billing.view'));
  const canManage = canRead && userHasCapability(user, 'billing.manage');
  const canWrite = canManage && network?.isReadOnly === false;

  return {
    actorId: user?.id,
    scope,
    canRead,
    canManage,
    canWrite,
    assertCurrent(write = false) {
      const decision = currentConfirmedNetworkDecision(transport, identity);
      if (!canRead || !decision || (write && (!canWrite || decision.read_only !== false))) {
        throw new DOMException('Billing access changed.', 'AbortError');
      }
    },
  };
}
