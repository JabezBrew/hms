import { clockNow, serverClockSource } from '@/shared/lib/serverClock';
import { onlineManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { clearWorkflowContinuity, getWorkflowContinuity, stagedNetworkDecision, subscribeWorkflowContinuity } from '@/shared/lib/workflowContinuity';
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client';
import { useAuth } from '@/lib/auth';
import { networkApi } from './api';
import { networkAccessScope } from './model';
import { useNetworkDecisionExpired } from './useNetworkDecisionExpired';
import { networkKeys } from './keys';

export { networkKeys } from './keys';
export function useV2TransportScope() { return useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey); }
export function useNetworkScope() { const { user } = useAuth(); return networkAccessScope(user, useV2TransportScope()); }
// Each outage retires the previous decision, including checks still in flight.
// Use the shared LAN-aware signal so a WAN outage alone does not close an Edge
// workspace. Keeping the old query data lets its original expiry timer run.
function createConnection() {
  let current = onlineManager.isOnline() ? null : { online: false };
  return {
    snapshot: () => current,
    subscribe: (notify, cancel) => onlineManager.subscribe(online => {
      current = online ? { online, since: clockNow(), checks: new WeakSet() } : { online };
      if (!online) cancel();
      notify();
    }),
    async check(signal) {
      const connection = current;
      const decision = await networkApi.current({ signal });
      if (!signal.aborted) connection?.checks?.add(decision);
      return decision;
    },
  };
}

export function useNetworkAccessDecision(enabled = true) {
  const proof = useNetworkScope();
  const client = useQueryClient();
  const [connection] = useState(createConnection);
  const subscribe = useCallback(notify => connection.subscribe(notify, () => {
    void client.cancelQueries({ queryKey: networkKeys.current(proof), exact: true });
  }), [client, connection, proof]);
  const link = useSyncExternalStore(subscribe, connection.snapshot);
  const continuity = useSyncExternalStore(subscribeWorkflowContinuity, getWorkflowContinuity, () => null);
  const [, tick] = useState(0);
  useEffect(() => { if (!continuity) return; const timer = window.setTimeout(() => tick((value) => value + 1), Math.max(0, continuity.stagedUntil - clockNow())); return () => window.clearTimeout(timer); }, [continuity]);
  const query = useQuery({ queryKey: networkKeys.current(proof), queryFn: ({ signal }) => connection.check(signal), enabled, networkMode: 'online',
    structuralSharing: false, retry: false, staleTime: 0, gcTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: 'always', refetchOnReconnect: 'always', refetchInterval: () => document.hidden || !onlineManager.isOnline() ? false : 15000 });
  const expired = useNetworkDecisionExpired(query.data);
  const staged = stagedNetworkDecision(proof);
  const stagedConfirmed = Boolean(staged && !expired && !query.isError && ['policy_version', 'classification', 'provenance', 'mode', 'access_allowed', 'read_only', 'reauth_required'].every((key) => query.data?.[key] === staged[key]));
  useEffect(() => { if (staged && (query.isError || expired || (query.isFetchedAfterMount && !stagedConfirmed))) clearWorkflowContinuity(); }, [staged, query.isError, query.isFetchedAfterMount, expired, stagedConfirmed]);
  const refetch = query.refetch;
  useEffect(() => { if (enabled && expired) void refetch(); }, [enabled, expired, refetch]);
  // Verified reauthentication and policy review also seed this exact key. Their
  // proof has to originate on this connection, even if delivered after a flap.
  const current = !link || (link.online && (link.checks.has(query.data) || serverClockSource(query.data)?.started > link.since));
  return { ...query, expired, offline: link?.online === false, isFetchedAfterMount: current && query.isFetchedAfterMount, stagedConfirmed: current && stagedConfirmed };
}
export function useNetworkPolicy(enabled) {
  const proof = useNetworkScope();
  return useQuery({ queryKey: networkKeys.policy(proof), queryFn: ({ signal }) => networkApi.policy({ signal }), enabled,
    structuralSharing: false, retry: false, staleTime: 0, gcTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: true });
}
