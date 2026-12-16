import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/lib/auth';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { scopedNotificationLifetime, useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { requestAuthorizationScope } from '@/shared/lib/authorizationScope';
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { currentNetworkReadOwnerValue, networkClockCurrent, subscribeNetworkOwner } from '@/lib/api/v2/networkAccessGuard';

const admissions = new WeakMap();
export const OBSERVATION_GENERATION = 'ordered-definition-v1';
export function observationKey(key, requestScope, admissionScope) {
  return [...key, { laboratory_observation: OBSERVATION_GENERATION, request_scope: requestScope, admission_scope: admissionScope }];
}
export function observationAdmitted(value) {
  return Boolean(value && typeof value === 'object' && admissions.get(value)?.isCurrent());
}
// RAM-only identity of an actually current response lease. This is neither a
// serialized cache key nor authority that can be minted from server timestamps.
export function observationAdmissionIdentity(value) {
  return observationAdmitted(value) ? admissions.get(value) : null;
}
export function copyObservationAdmission(source, target) {
  if (source && target && typeof target === 'object' && observationAdmitted(source)) admissions.set(target, admissions.get(source));
  return target;
}
function admit(value, lease) {
  if (!value || typeof value !== 'object') return value;
  admissions.set(value, lease);
  if (value.timeline && typeof value.timeline === 'object') admit(value.timeline, lease);
  for (const key of ['results', 'lab_results']) {
    if (Array.isArray(value[key])) value[key].forEach(row => admit(row, lease));
  }
  return value;
}

// Immutable value snapshots remain private RAM facts. Query hashes partition
// caches; equality of those hashes never establishes response ownership.
function canonicalValue(value, seen = new Set(), depth = 0) {
  const unavailable = () => { throw new TypeError('Current read ownership could not be confirmed.'); };
  if (value === null) return ['null'];
  if (value === undefined) return ['undefined'];
  if (typeof value === 'string' || typeof value === 'boolean') return [typeof value, value];
  if (typeof value === 'number') { if (!Number.isFinite(value)) return unavailable(); return ['number', value]; }
  if (typeof value !== 'object' || depth > 32 || seen.has(value) || Object.getOwnPropertySymbols(value).length) return unavailable();
  const array = Array.isArray(value), prototype = Object.getPrototypeOf(value);
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return unavailable();
  const properties = Object.getOwnPropertyDescriptors(value);
  const keys = Object.keys(properties).filter(key => !(array && key === 'length'));
  if (keys.some(key => !properties[key].enumerable || !Object.hasOwn(properties[key], 'value'))) return unavailable();
  if (array && (keys.length !== value.length || keys.some((key, index) => key !== String(index)))) return unavailable();
  seen.add(value);
  try {
    return array ? ['array', keys.map(key => canonicalValue(properties[key].value, seen, depth + 1))]
      : ['object', keys.sort().filter(key => properties[key].value !== undefined)
        .map(key => [key, canonicalValue(properties[key].value, seen, depth + 1)])];
  } finally { seen.delete(value); }
}
const exactValue = value => JSON.stringify(canonicalValue(value));
const sortedFacts = value => {
  if (value == null) return [];
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new TypeError('Current read ownership could not be confirmed.');
  return [...value].sort();
};

export function useObservationScope(admissionEnabled = true, readContext = null, readOwner) {
  const { user, getAccessToken } = useAuth();
  const network = useReadOnlyMode({ optional: true });
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  const networkOwner = useSyncExternalStore(subscribeNetworkOwner, currentNetworkReadOwnerValue, currentNetworkReadOwnerValue);
  const rust = isRustV2ApiMode();
  const requestScope = requestAuthorizationScope(user, transport);
  const hasRelatedOwner = readOwner !== undefined;
  const access = user?.accessContext, decision = network?.networkDecision;
  let snapshot;
  try {
    const { auth_clock: _clock, ...security } = access?.auth_security || {};
    const token = rust && typeof getAccessToken === 'function' ? getAccessToken() : null;
    const contextValue = canonicalValue(readContext);
    snapshot = { contextValue, context: JSON.stringify(contextValue), target: exactValue(hasRelatedOwner ? readOwner : readContext),
      owner: exactValue([rust, user?.id, user?.facilityCode, access?.facility_id, access?.active_profile,
        access?.session_version, access?.permission_version, sortedFacts(user?.adminAccess?.capabilities),
        sortedFacts(access?.features), sortedFacts(access?.patient_visibility), access?.auth_security ? security : null,
        token, transport, networkOwner, network?.networkConfirmed, network?.canRead, network?.isReadOnly,
        decision?.policy_version, decision?.classification, decision?.provenance, decision?.mode, decision?.access_allowed,
        decision?.read_only, decision?.reauth_required, decision?.reauth_expires_at]) };
  } catch { snapshot = null; } // Unsupported mutable shapes cannot establish an exact read owner.
  // Use the same genuine sanitized lifetime as the notification lease. Local
  // display admission can only restrict it; it cannot grant network access.
  const externallyReady = admissionEnabled && (!rust || Boolean(snapshot && user?.id && network?.networkConfirmed === true && network.canRead === true && networkClockCurrent(network.networkDecision)));
  const context = hashQueryValue(JSON.stringify([requestScope, admissionEnabled, externallyReady, snapshot?.contextValue ?? null]));
  const projectedLifetime = scopedNotificationLifetime(user, transport, network, context, rust).scope;
  const captureNotification = useScopedNotifications(context);
  const owner = snapshot?.owner ?? null, target = snapshot?.target ?? null, exactContext = snapshot?.context ?? null;
  const facts = exactValue([owner, target, exactContext, hasRelatedOwner, admissionEnabled, externallyReady]);
  const [lifetime, setLifetime] = useState(() => ({ facts, owner, projection: projectedLifetime,
    generation: 0, collision: 0, instance: crypto.randomUUID() }));
  const localCurrent = lifetime.facts === facts && lifetime.projection === projectedLifetime;
  // Conceal synchronously above the query; commit a new revocable generation
  // before enabling its replacement observer. No private fact enters its key.
  useLayoutEffect(() => {
    if (!localCurrent) setLifetime(previous => previous.facts === facts && previous.projection === projectedLifetime ? previous : {
      ...previous, facts, owner, projection: projectedLifetime, generation: previous.generation + 1,
      collision: previous.projection === projectedLifetime ? previous.collision + 1 : 0,
    });
  }, [facts, localCurrent, owner, projectedLifetime]);
  // Each mounted observer owns its partition, even when exact targets have
  // equal digests. Restoration keeps this instance; a collision still rotates
  // its local generation. No global registry or private fact enters the key.
  const lifetimeScope = `${projectedLifetime}:${lifetime.instance}:${lifetime.collision}`;
  const readReady = externallyReady && (!rust || localCurrent);
  const committed = useRef(null);
  useLayoutEffect(() => {
    const gate = { active: readReady, facts, generation: lifetime.generation }; committed.current = gate;
    return () => { gate.active = false; };
  }, [facts, lifetime.generation, readReady]);
  const capture = useCallback(() => {
    const gate = committed.current, lease = captureNotification();
    return { owner, target, context: exactContext, related: hasRelatedOwner,
      isCurrent: () => Boolean(readReady && gate?.active && gate.facts === facts
        && gate.generation === lifetime.generation && committed.current === gate
        && currentNetworkReadOwnerValue() === networkOwner && lease.isCurrent()) };
  }, [captureNotification, exactContext, facts, hasRelatedOwner, lifetime.generation, networkOwner, owner, readReady, target]);
  const admits = (value, { related = false } = {}) => {
    const lease = value && typeof value === 'object' ? admissions.get(value) : null;
    return Boolean(readReady && lease?.isCurrent() && lease.owner === owner && lease.target === target
      && (lease.context === exactContext || (related && hasRelatedOwner && lease.related)));
  };
  const rebinding = externallyReady && !localCurrent && owner === lifetime.owner;
  return { rust, requestScope, lifetimeScope, capture, readReady, rebinding, admits, snapshotValid: Boolean(snapshot) };
}
export async function readObservation(scope, read, signal) {
  if (!scope.rust) return read(signal);
  const lease = scope.capture();
  if (signal?.aborted || !lease.isCurrent()) throw new DOMException('Aborted', 'AbortError');
  const value = await read(signal);
  if (signal?.aborted || !lease.isCurrent()) throw new DOMException('Aborted', 'AbortError');
  return admit(value, lease);
}
export function useObservationQuery({ queryKey: baseKey, read, readOwner, enabled = true, searchPending, ...options }) {
  // Detach from the superseded read immediately, including when paging back
  // to page one. Never put a draft or an unconfirmed result in the cache.
  const queryKey = searchPending ? [...baseKey, 'search-pending'] : baseKey;
  const scope = useObservationScope(enabled, queryKey, readOwner);
  const key = scope.rust ? observationKey(scope.snapshotValid ? queryKey : ['laboratory', 'observation-unavailable'], scope.requestScope, scope.lifetimeScope) : queryKey;
  const query = useQuery({ ...options, queryKey: key,
    queryFn: ({ signal }) => {
      if (searchPending) throw new DOMException('Aborted', 'AbortError');
      return readObservation(scope, read, signal);
    },
    enabled: enabled && !searchPending && scope.readReady,
    ...(scope.rust ? { retry: false, staleTime: 0, structuralSharing: false, refetchOnMount: 'always' } : {}),
  });
  // Keep search controls mounted during the one-render scope handoff for
  // this same owner. Read admission and actual failures still take priority.
  const rebinding = searchPending !== undefined && scope.rust && scope.rebinding;
  const waiting = searchPending || rebinding;
  const unavailable = scope.rust && enabled && !scope.readReady && !rebinding ? new Error('Current laboratory access is being confirmed.') : null;
  const current = !waiting && (!scope.rust || Boolean(enabled && scope.readReady && !query.error && scope.admits(query.data)));
  return {
    ...query,
    error: query.error || unavailable,
    data: current ? query.data : undefined,
    observationCurrent: current,
    observationQueryKey: key,
    ...(waiting && { isLoading: true, isFetching: true }),
  };
}
