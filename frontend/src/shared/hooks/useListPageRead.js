import { useMemo, useSyncExternalStore } from 'react';
import { keepPreviousData, replaceEqualDeep, skipToken } from '@tanstack/react-query';
import { getV2ClientScopeKey, getV2ReadOwnerEpoch, subscribeV2ClientScope } from '@/lib/api/v2/session';
import {
  currentConfirmedNetworkDecision, currentNetworkReadOwnerValue, subscribeNetworkOwner,
} from '@/lib/api/v2/networkAccessGuard';
import { clockDenialEpoch, subscribeServerClockDenials } from '@/shared/lib/serverClock';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';

// Move this observer off the prior request immediately. TanStack cancels it
// if nobody else needs it. Never fetch the old term at the newly reset page.
export function pendingListSearch(queryKey, pending) {
  return pending
    ? { queryKey: ['pending-list-search', ...queryKey], enabled: false, queryFn: skipToken }
    : {};
}

function subscribePageOwner(notify) {
  const offOwner = subscribeNetworkOwner(notify);
  const offClient = subscribeV2ClientScope(notify);
  const offDenials = subscribeServerClockDenials(notify);
  return () => { offOwner(); offClient(); offDenials(); };
}

function pageOwner(authority) {
  const transport = getV2ClientScopeKey();
  const decision = currentConfirmedNetworkDecision(transport, authority);
  const owner = currentNetworkReadOwnerValue();
  if (!owner || !decision) return null;
  return JSON.stringify([getV2ReadOwnerEpoch(), clockDenialEpoch(), transport, decision.policy_version, decision.classification,
    decision.provenance, decision.mode, decision.read_only, decision.reauth_required,
    decision.reauth_expires_at, decision.reason]);
}

// Only actual successful responses seen by this mounted list are eligible.
// A query-key digest, cached copy or another observer cannot establish access.
function createPageLease() {
  let admitted = new WeakSet();
  return {
    remember(page) { if (page && typeof page === 'object') admitted.add(page); },
    has(page) { return admitted.has(page); },
    clear() { admitted = new WeakSet(); },
  };
}

export function useListPageRead({ user, enabled, selection, read }) {
  const authority = authorizationIdentity(user);
  const owner = useSyncExternalStore(subscribePageOwner,
    () => enabled && user?.id ? pageOwner(authority) : null, () => null);
  const scope = owner && JSON.stringify([owner, authority, selection]);
  const lease = useMemo(() => scope && createPageLease(), [scope]);

  if (!lease) return { queryFn: read, placeholderData: undefined };
  const current = () => pageOwner(authority) === owner;
  return {
    // Preserve TanStack's normal sharing for unchanged poll responses. Only
    // transfer admission to a shared object if the new read was authorized.
    structuralSharing: (previous, next) => {
      const shared = replaceEqualDeep(previous, next);
      if (lease.has(next)) lease.remember(shared);
      return shared;
    },
    retry: false,
    queryFn: async (context) => {
      try {
        const result = await read(context);
        if (!context.signal.aborted && current()) lease.remember(result);
        return result;
      } catch (error) {
        if (!context.signal.aborted) lease.clear();
        throw error;
      }
    },
    placeholderData: (data, previous) => previous?.state.status === 'success'
      && !previous.state.isInvalidated && lease.has(data) && current()
      ? keepPreviousData(data) : undefined,
  };
}
