import { useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AuthContext } from '@/lib/auth/AuthContext';
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/session';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import {
  currentConfirmedNetworkDecision, currentNetworkAuthorityScope,
  currentNetworkReadOwnerValue, subscribeNetworkOwner,
} from '@/lib/api/v2/networkAccessGuard';
import {
  COCKPIT_CACHE_CATEGORIES, cockpitCatalogGeneration, createCockpitCacheScope,
  deleteCockpitCacheEntry, getCockpitCacheEntry, putCockpitCacheEntry,
} from '@/lib/cockpit-cache';
import { staticCatalogKey, validStaticCatalogEntry } from '@/lib/staticCatalogMetadata';
import { authorizationIdentity, requestAuthorizationScope } from '@/shared/lib/authorizationScope';
import { clockGeneration, subscribeServerClockDenials } from '@/shared/lib/serverClock';
import { keyWith } from '@/shared/lib/queryKeys';

const category = COCKPIT_CACHE_CATEGORIES.STATIC_CATALOG;

export function useCatalogRequestScope() {
  const auth = useContext(AuthContext);
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  return isRustV2ApiMode() && auth?.user ? requestAuthorizationScope(auth.user, transport) : null;
}

// A transport hash changes on every rotation. The read owner already contains
// the user's canonical permission, profile, feature and visibility facts.
// Only its digest, scoped to this network decision, may reach IndexedDB.
function policyValue() {
  const decision = currentConfirmedNetworkDecision(getV2ClientScopeKey(), currentNetworkAuthorityScope());
  return decision && JSON.stringify([decision.classification, decision.provenance, decision.policy_version,
    decision.mode, decision.access_allowed, decision.read_only, decision.reauth_required,
    decision.reauth_expires_at, decision.reason]);
}

async function diskScope(owner, policy) {
  const bytes = new TextEncoder().encode(JSON.stringify([owner, policy]));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const userId = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  return createCockpitCacheScope({ userId });
}

function useCatalogLease(key) {
  const auth = useContext(AuthContext);
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  const owner = useSyncExternalStore(subscribeNetworkOwner, currentNetworkReadOwnerValue, currentNetworkReadOwnerValue);
  const policy = useSyncExternalStore(subscribeNetworkOwner, policyValue, policyValue);
  const epoch = useSyncExternalStore(subscribeServerClockDenials, clockGeneration, clockGeneration);
  const ready = Boolean(key && auth?.isAuthenticated && auth.sessionReady && auth.user?.id
    && isRustV2ApiMode() && globalThis.crypto?.subtle && auth.getAccessToken?.());
  const authority = ready ? authorizationIdentity(auth.user) : null;
  const getToken = auth?.getAccessToken;
  const generation = cockpitCatalogGeneration();

  return useMemo(() => {
    if (!authority || !owner || !policy || currentNetworkAuthorityScope() !== authority) return null;
    return {
      scope: () => diskScope(owner, policy),
      current: () => Boolean(getToken?.()) && generation === cockpitCatalogGeneration()
        && epoch === clockGeneration() && transport === getV2ClientScopeKey()
        && owner === currentNetworkReadOwnerValue() && currentNetworkAuthorityScope() === authority
        && policy === policyValue(),
    };
  }, [authority, owner, policy, epoch, transport, generation, getToken]);
}

// Persisted geometry is a separate, non-actionable query. Its initialData
// cannot satisfy, delay, cancel or establish freshness for a live catalog.
export function useStaticCatalogMetadata(result, { catalog, variant, eligible, project }) {
  const client = useQueryClient();
  const key = eligible === true ? staticCatalogKey(catalog, variant) : null;
  const lease = useCatalogLease(key);
  const [preview, setPreview] = useState(null);
  const pending = result?.isLoading && !result.failureCount && !result.isPlaceholderData;
  const request = useRef(null);
  const attempt = useMemo(() => pending && lease ? { lease, key } : null, [pending, lease, key]);

  useEffect(() => {
    if (!attempt || !lease) return;
    let disposed = false;
    const current = () => !disposed && lease.current();
    async function hydrate() {
      const scope = await lease.scope();
      if (!current()) return;
      const entry = await getCockpitCacheEntry(scope, category, key);
      if (!entry || !current()) return;
      const metadata = await client.ensureQueryData({
        queryKey: keyWith('static-catalog', scope.scopeKey, key),
        initialData: entry.metadata,
        initialDataUpdatedAt: 0,
        staleTime: 0,
        gcTime: 0,
      });
      if (current() && validStaticCatalogEntry(key, { nonPhi: true, metadata })
        && JSON.stringify(metadata) === JSON.stringify(entry.metadata)) {
        setPreview({ attempt, metadata });
      }
    }
    void hydrate().catch(() => {}); // Storage failure leaves the ordinary loader intact.
    return () => { disposed = true; };
  }, [attempt, client, lease, key]);

  const { isFetching, isSuccess, isError, isFetchedAfterMount, isPlaceholderData, data,
    dataUpdatedAt, errorUpdatedAt } = result || {};
  useEffect(() => {
    if (isFetching) {
      if (!request.current?.fetching) request.current = { lease, key, fetching: true };
      return;
    }
    const prior = request.current;
    request.current = { lease, key, errorUpdatedAt, fetching: false };
    if (!lease || prior?.lease !== lease || prior.key !== key || !isFetchedAfterMount || isPlaceholderData) return;
    // A fast refetch failure can batch both notifications into one render.
    // Only an observed fetch may save, but even a batched failure can evict.
    if (!prior.fetching && !(isError && prior.errorUpdatedAt !== errorUpdatedAt)) return;
    async function save() {
      const scope = await lease.scope();
      if (!lease.current()) return;
      const metadata = isSuccess && !isError ? project(data) : null;
      if (metadata == null) {
        await deleteCockpitCacheEntry(scope, category, key);
        return;
      }
      await putCockpitCacheEntry(scope, category, key, { nonPhi: true, metadata },
        { nonPhi: true, current: lease.current });
    }
    void save().catch(() => {}); // No persistent feature is required to view a live catalog.
  }, [data, dataUpdatedAt, errorUpdatedAt, isError, isFetchedAfterMount, isFetching, isPlaceholderData, isSuccess, key, lease, project]);

  return attempt && preview?.attempt === attempt && lease.current() ? preview.metadata : null;
}

export function useStaticCatalogQuery(options, config) {
  const result = useQuery(options);
  const catalogMetadata = useStaticCatalogMetadata(result, {
    ...config, eligible: config.eligible && options.enabled !== false,
  });
  return { ...result, catalogMetadata };
}
