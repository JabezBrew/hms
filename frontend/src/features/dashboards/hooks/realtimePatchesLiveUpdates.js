import { useReducer } from 'react';
import { validRealtimePatch } from '@/hooks/websocket/realtimeDelta';

const LIVE_UPDATE_CONNECTION_INITIAL_STATE = Object.freeze({
  isConnected: false,
  connectionError: null,
});

function nextLiveUpdateConnectionState(state, next) {
  if (
    state.isConnected === next.isConnected
    && state.connectionError === next.connectionError
  ) {
    return state;
  }
  return next;
}

function liveUpdateConnectionStateReducer(state, action) {
  switch (action.type) {
    case 'opened':
      return nextLiveUpdateConnectionState(state, {
        isConnected: true,
        connectionError: null,
      });
    case 'closed':
      return nextLiveUpdateConnectionState(state, {
        ...state,
        isConnected: false,
      });
    case 'errored':
      return nextLiveUpdateConnectionState(state, {
        ...state,
        connectionError: action.error || new Error('WebSocket connection failed'),
      });
    case 'failed':
      return nextLiveUpdateConnectionState(state, {
        ...state,
        connectionError: new Error('WebSocket reconnection attempts exhausted'),
      });
    default:
      return state;
  }
}

export function useLiveUpdateConnectionState() {
  return useReducer(liveUpdateConnectionStateReducer, LIVE_UPDATE_CONNECTION_INITIAL_STATE);
}

const FRESHNESS_EVENT_TYPES = new Set([
  'dashboard.projection_freshness',
  'ward_board.projection_freshness',
  'laboratory.order_status_summary_updated',
]);

function normalizeRealtimeDelta(event = {}) {
  if (event?.payload?.event_type) {
    return event.payload;
  }
  return event;
}

function normalizeDashboardToken(value) {
  return value ? String(value).trim().toLowerCase() : null;
}

function shouldPatchFreshness(delta, expectedDashboard) {
  if (!delta?.event_type || !FRESHNESS_EVENT_TYPES.has(delta.event_type)) {
    return false;
  }
  const eventDashboard = normalizeDashboardToken(delta.dashboard ?? delta.patch?.dashboard);
  const expected = normalizeDashboardToken(expectedDashboard);
  return !eventDashboard || !expected || eventDashboard === expected;
}

function patchFreshnessValue(current, delta) {
  if (!current || typeof current !== 'object' || Array.isArray(current)) {
    return current;
  }
  const occurredAt = delta.occurred_at ?? delta.generated_at ?? new Date().toISOString();
  return {
    ...current,
    generated_at: current.generated_at ?? occurredAt,
    projection_fresh_at: occurredAt,
    realtime_freshness: {
      event_type: delta.event_type,
      entity_type: delta.entity_type,
      version: delta.version ?? null,
      occurred_at: occurredAt,
    },
  };
}

export function patchDashboardProjectionFreshness(
  queryClient,
  queryKey,
  event,
  expectedDashboard = null,
) {
  const delta = normalizeRealtimeDelta(event);
  if (!shouldPatchFreshness(delta, expectedDashboard)) {
    return false;
  }

  let patched = false;
  queryClient.setQueriesData({ queryKey }, (current) => {
    const next = patchFreshnessValue(current, delta);
    if (next !== current) {
      patched = true;
    }
    return next;
  });
  return patched;
}

const PENDING_SNAPSHOT_QUIET_MS = 1_000;

// A dashboard event dates the server projection, not the metrics we read over
// HTTP. Keep the snapshot's generated_at, stale flag and cache age intact.
export function patchRustDashboardFreshness(client, queryKey, delta, context) {
  const { facility_id: facility, active_profile: profile } = context ?? {};
  if (!profile || !validRealtimePatch('dashboard', delta, facility)) return false;

  const filters = { queryKey, exact: true, type: 'active' };
  const query = client.getQueryCache().find(filters);
  const state = query?.state;
  const meta = state?.data?.meta;
  if (state?.status !== 'success' || state.isInvalidated || state.fetchStatus !== 'idle'
    || meta?.deployment_profile !== profile || !Array.isArray(state.data.metrics)
    || !Number.isFinite(Date.parse(meta.generated_at))) return false;

  if (Date.parse(delta.occurred_at) <= Date.parse(meta.projection_fresh_at ?? meta.generated_at)) return true;
  // Already advertising a pending projection. Leave the last second of
  // the in-progress polling window untouched, even if updates keep coming.
  const interval = query.options.refetchInterval;
  if (meta.realtime_freshness && typeof interval === 'function') {
    const remaining = interval(query);
    if (Number.isFinite(remaining) && remaining <= PENDING_SNAPSHOT_QUIET_MS) return true;
  }

  const { event_type, entity_type, version, occurred_at } = delta;
  client.setQueriesData(filters, current => ({
    ...current,
    meta: {
      ...current.meta,
      projection_fresh_at: occurred_at,
      realtime_freshness: { event_type, entity_type, version, occurred_at },
    },
  }), { updatedAt: state.dataUpdatedAt });
  return true;
}

// TanStack restarts its interval on every cache update. A stream of metadata
// must not postpone the next authorized read of the actual metrics.
export function dashboardSnapshotInterval(interval) {
  if (typeof interval !== 'number' || interval <= 0) return interval;
  return ({ state }) => {
    if (!state.data?.meta?.realtime_freshness || state.fetchStatus !== 'idle' || state.status !== 'success') return interval;
    return Math.min(interval, Math.max(1, state.dataUpdatedAt + interval - Date.now()));
  };
}
