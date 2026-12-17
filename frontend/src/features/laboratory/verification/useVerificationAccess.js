import { useEffect, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/lib/auth';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client';
import { networkClockCurrent } from '@/lib/api/v2/networkAccessGuard';
import { userHasCapability } from '@/shared/lib/access';
import { authorizationScope } from '@/shared/lib/authorizationScope';
import { passwordProofBudget } from '@/features/auth/clock';
import { factorApi } from '@/features/auth/api';
import { observationAdmitted, readObservation, useObservationScope } from '../ordered-definition/readScope';
import { verificationTransportReady } from './transport';
import { verificationKeys } from './keys';

export function verificationReadAccess(user, sessionReady, budget, network) {
  return Boolean(user?.id && user.accessContext?.facility_id && user.accessContext?.active_profile
    && sessionReady === true && Number.isFinite(budget?.remaining) && budget.remaining > 0
    && Number.isFinite(budget.localRemaining) && budget.localRemaining > 0 && !budget.checking
    && user.accessContext.features?.includes('laboratory') && user.accessContext.patient_visibility?.includes('demographics')
    && userHasCapability(user, 'patient.demographics.view')
    && (userHasCapability(user, 'laboratory.order.manage') || userHasCapability(user, 'laboratory.result.verify'))
    && network?.networkConfirmed === true && network.canRead === true && networkClockCurrent(network.networkDecision));
}
export function verificationCredentialBudget(value) {
  return observationAdmitted(value) ? passwordProofBudget(value) : 0;
}
export function useVerificationAccess() {
  const { user, sessionReady, getSessionBudget } = useAuth(), network = useReadOnlyMode({ optional: true });
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  const budget = typeof getSessionBudget === 'function' ? getSessionBudget() : null;
  const scope = authorizationScope(user, transport), canRead = verificationReadAccess(user, sessionReady, budget, network);
  const canReview = canRead && userHasCapability(user, 'laboratory.result.verify') && verificationTransportReady();
  const observation = useObservationScope(canReview, 'laboratory-verification-authority');
  // Credential reads rotate with strict transport admission even when verified
  // workflow continuity deliberately retains the surrounding UI instance.
  const assurance = useQuery({ queryKey: verificationKeys.assurance(observation.requestScope, observation.lifetimeScope),
    queryFn: ({ signal }) => readObservation(observation, () => factorApi.assurance({ signal }), signal),
    enabled: canReview && observation.readReady, retry: false, staleTime: 0, gcTime: 0, structuralSharing: false, refetchOnMount: 'always',
  });
  const remaining = canReview && !assurance.error && !assurance.isFetching && assurance.isFetchedAfterMount
    ? Math.min(verificationCredentialBudget(assurance.data), budget.remaining, budget.localRemaining) : 0;
  const [, refreshDeadline] = useState(0);
  // Schedule concealment from the existing genuine monotonic proof. This timer
  // creates no clock, credential freshness or authorization lifetime.
  useEffect(() => {
    if (!(remaining > 0)) return undefined;
    const timer = setTimeout(() => refreshDeadline(value => value + 1), Math.min(remaining, 60000));
    return () => clearTimeout(timer);
  }, [remaining]);
  const canWrite = Boolean(canReview && remaining > 0
    && user.accessContext.auth_security?.privileged_actions_allowed === true && network.isReadOnly === false);
  return { scope, canRead, canReview, canWrite, observation, requestReauthentication: network?.requestReauthentication };
}
