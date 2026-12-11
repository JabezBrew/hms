import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/lib/auth';
import { factorApi } from '@/features/auth/api';
import { clockInstant } from '@/features/auth/clock';
import { serverClock } from '@/shared/lib/serverClock';
import { isCurrentReadDenial } from '@/lib/api/v2/readDenials';
import { observationAdmitted, readObservation, useObservationScope } from '../../ordered-definition/readScope';

export function ordinaryDefinitionBudget(value) {
  if (!observationAdmitted(value)) return 0;
  const proof = serverClock(value);
  if (!proof) return 0;
  try {
    proof.assertResponse();
    const span = clockInstant(value.password_fresh_until) - clockInstant(value.password_verified_at);
    if (span < 0n || span > 900000000000n) return 0;
    return Math.max(0, Math.min(proof.tokenRemaining(), proof.remaining(value.password_fresh_until)));
  }
  catch { return 0; }
}
export function useDefinitionAccess(base, onDenied) {
  const { sessionReady, getSessionBudget } = useAuth();
  const session = typeof getSessionBudget === 'function' ? getSessionBudget() : null;
  const liveSession = () => { const value = typeof getSessionBudget === 'function' ? getSessionBudget() : null;
    return Boolean(sessionReady === true && value && !value.checking && value.remaining > 0 && value.localRemaining > 0); };
  const enabled = Boolean(base.readReady && liveSession());
  const observation = useObservationScope(enabled, 'laboratory-test-definition-authority');
  const query = useQuery({ queryKey: ['laboratory', 'test-definitions', 'ordinary-credentials', observation.requestScope, observation.lifetimeScope],
    queryFn: ({ signal }) => readObservation(observation, () => factorApi.assurance({ signal }), signal),
    enabled: enabled && observation.readReady, retry: false, staleTime: 0, gcTime: 0, structuralSharing: false, refetchOnMount: 'always',
  });
  const currentProof = enabled && observation.readReady && !query.error && !query.isFetching && query.isFetchedAfterMount && observation.admits(query.data);
  const remaining = currentProof ? Math.min(ordinaryDefinitionBudget(query.data), session.remaining, session.localRemaining) : 0;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!(remaining > 0)) return undefined;
    const timer = setTimeout(() => tick(value => value + 1), Math.min(remaining, 60000));
    return () => clearTimeout(timer);
  }, [remaining]);
  useEffect(() => { if (isCurrentReadDenial(query.error)) onDenied(); }, [query.error, onDenied]);
  const currentWriteAllowed = () => Boolean(currentProof && base.canWrite && liveSession() && ordinaryDefinitionBudget(query.data) > 0);
  return { ...base, observation, readReady: enabled && observation.readReady,
    canWrite: currentWriteAllowed(), canRecover: currentWriteAllowed(), currentWriteAllowed,
    refreshCredentials: query.refetch };
}
