import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { factorApi } from '@/features/auth/api';
import { hasFreshPasskey } from '@/features/auth/model';
import { useV2TransportScope } from '@/features/settings/network/hooks';
import { useAuth } from '@/lib/auth';
import { currentConfirmedNetworkDecision } from '@/lib/api/v2/networkAccessGuard';
import { userHasCapability } from '@/shared/lib/access';
import { authorizationIdentity, requestAuthorizationScope } from '@/shared/lib/authorizationScope';
import { createKeyFactory } from '@/shared/lib/queryKeys';
import { serverClock } from '@/shared/lib/serverClock';

export const nhisSettlementKeys = createKeyFactory('nhisSettlement');

export function useNhisSettlementAccess(checkCredential = false) {
  const { user, sessionReady } = useAuth();
  const network = useReadOnlyMode({ optional: true });
  const transport = useV2TransportScope();
  const identity = authorizationIdentity(user);
  const scope = requestAuthorizationScope(user, transport);
  const canRead = Boolean(user?.id && sessionReady !== false && userHasCapability(user, 'nhis.claim.manage') && network?.canRead);
  const enrolled = user?.accessContext?.auth_security?.passkey_enrolled === true;
  const assertRead = () => {
    const decision = currentConfirmedNetworkDecision(transport, identity);
    if (!canRead || !decision) throw new Error('Current NHIS access could not be confirmed.');
    return decision;
  };
  const assurance = useQuery({
    queryKey: nhisSettlementKeys.detail(scope),
    queryFn: async ({ signal }) => {
      assertRead();
      const value = await factorApi.assurance({ signal });
      assertRead();
      return value;
    },
    enabled: canRead && enrolled && checkCredential,
    gcTime: 0,
    retry: false,
    structuralSharing: false,
    refetchOnMount: 'always',
  });
  const proof = assurance.isFetchedAfterMount && !assurance.isError && !assurance.isFetching ? assurance.data : null;
  const budget = () => {
    const clock = serverClock(proof);
    if (!clock || !hasFreshPasskey(proof.assurance)) return 0;
    const available = Math.min(clock.tokenRemaining(), clock.remaining(proof.password_fresh_until), clock.remaining(proof.assurance.expires_at));
    return available > 0 && Number.isFinite(available) ? available : 0;
  };
  const remaining = budget();
  const credentialReady = canRead && remaining > 0 && network?.isReadOnly === false;
  const clock = serverClock(proof);
  const currentDay = credentialReady ? new Date(Number((clock.database + clock.elapsed()) / 1_000_000n)).toISOString().slice(0, 10) : null;
  const [, update] = useState(0);
  useEffect(() => {
    if (remaining <= 0) return;
    const timeout = setTimeout(() => update((now) => now + 1), Math.min(remaining, 60_000));
    return () => clearTimeout(timeout);
  }, [remaining]);

  return {
    actorId: user?.id,
    scope,
    canRead,
    enrolled,
    checking: assurance.isFetching,
    readOnly: network?.isReadOnly !== false,
    canRecover: credentialReady,
    canWrite: credentialReady,
    currentDay,
    assertRead,
    assertCredential() {
      const decision = assertRead();
      if (budget() <= 0 || decision.read_only !== false) throw new Error('Fresh approval is required for NHIS settlement.');
    },
  };
}
