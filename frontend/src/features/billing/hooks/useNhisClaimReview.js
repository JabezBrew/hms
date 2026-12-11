import { useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { billingApi } from '@/features/billing/api';
import { useAuth } from '@/lib/auth';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client';
import { currentConfirmedNetworkDecision, networkClockCurrent } from '@/lib/api/v2/networkAccessGuard';
import { userHasCapability } from '@/shared/lib/access';
import { authorizationIdentity, requestAuthorizationScope } from '@/shared/lib/authorizationScope';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { createKeyFactory } from '@/shared/lib/queryKeys';

const claimReviewKeys = createKeyFactory('nhisClaimReview');
const CLAIM_ID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

export function useNhisClaimReview(claimId) {
  const { user } = useAuth();
  const access = useReadOnlyMode({ optional: true });
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  const authority = authorizationIdentity(user);
  const decision = access?.networkDecision;
  const scope = requestAuthorizationScope(user, transport);
  const id = CLAIM_ID.test(claimId) ? claimId.toLowerCase() : null;
  const canRead = Boolean(id && userHasCapability(user, 'nhis.claim.manage') && access?.canRead && networkClockCurrent(decision));
  const query = useQuery({
    queryKey: claimReviewKeys.detail(hashQueryValue(JSON.stringify([scope, id, canRead, decision?.policy_version, decision?.classification, decision?.mode]))),
    queryFn: async ({ signal }) => {
      if (!currentConfirmedNetworkDecision(transport, authority)) throw new Error('Claim access could not be confirmed.');
      const claim = await billingApi.getClaim(id, { signal });
      if (claim?.id !== id || !currentConfirmedNetworkDecision(transport, authority)) throw new Error('Claim access could not be confirmed.');
      return claim;
    },
    enabled: canRead,
    gcTime: 0,
    retry: false,
    refetchOnMount: 'always',
  });

  return {
    claim: canRead && query.isFetchedAfterMount && !query.isFetching && !query.isError ? query.data : null,
    canRead,
    isLoading: canRead && (query.isFetching || !query.isFetchedAfterMount),
    refetch: query.refetch,
  };
}
