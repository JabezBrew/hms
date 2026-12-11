import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { useAuth } from '@/lib/auth';
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client';
import {
  currentConfirmedNetworkDecision, currentNetworkReadOwnerValue, subscribeNetworkOwner,
} from '@/lib/api/v2/networkAccessGuard';
import { buildV2ApiUrl, isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { usePageVisibility } from '@/shared/hooks/usePageVisibility';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { serverClock } from '@/shared/lib/serverClock';

const PROTOCOL = 'hms.realtime.v2';
const STREAMS = {
  dashboard: { event: 'dashboard.projection_freshness', channelName: /^facility:[A-Za-z0-9_-]{12}:dashboard$/ },
  notifications: { event: 'notifications.summary_updated', channelName: /^facility:[A-Za-z0-9_-]{12}:notifications$/ },
  ward_board: {
    event: 'ward_board.projection_freshness', channelName: /^facility:[A-Za-z0-9_-]{12}:ward_board$/,
    targetParam: 'ward_id', entityType: 'ward_board_projection', field: 'placement_revision',
  },
  laboratory: {
    event: 'laboratory.order_status_summary_updated', channelName: /^facility:[A-Za-z0-9_-]{12}:laboratory$/,
    targetParam: 'order_id', entityType: 'laboratory_order_summary', field: 'status',
  },
};
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const INITIAL_FRAME_TIMEOUT = 8_000;
const AUTH_CHECK_INTERVAL = 15_000;
const REFRESH_INTERVAL = 5_000;
const MAX_RETRIES = 5;

function socketUrl(channel, targetId) {
  let url;
  try {
    url = new URL(buildV2ApiUrl('/api/v2/realtime/ws'), window.location.origin);
  } catch {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.protocol === 'https:') url.protocol = 'wss:';
  else if (url.protocol === 'http:' && window.location.protocol === 'http:') url.protocol = 'ws:';
  else return null;
  url.searchParams.set('channel_kind', channel);
  url.searchParams.set('continuous', 'true');
  const { targetParam } = STREAMS[channel];
  if (targetParam) url.searchParams.set(targetParam, targetId);
  return url.href;
}

function remainingLease({ authority, getAccessToken, getSessionBudget, owner, policyVersion, token, transport }) {
  if (getAccessToken() !== token || transport !== getV2ClientScopeKey()
    || owner !== currentNetworkReadOwnerValue()) return 0;
  const decision = currentConfirmedNetworkDecision(transport, authority);
  if (decision?.policy_version !== policyVersion) return 0;
  const budget = getSessionBudget?.();
  const clock = serverClock(decision);
  if (!clock || !budget || budget.checking) return 0;
  const offsiteRemaining = decision.classification === 'offsite' && decision.mode === 'fresh_reauth'
    ? clock.remaining(decision.reauth_expires_at) : Infinity;
  return Math.min(budget.remaining, budget.localRemaining, clock.tokenRemaining(), offsiteRemaining);
}

function isCurrentHint(value, channel, facilityId) {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const message = JSON.parse(value);
    const payload = message?.payload;
    const stream = STREAMS[channel];
    return message?.message_type === 'delta'
      && typeof message.channel_name === 'string' && stream.channelName.test(message.channel_name)
      && payload?.event_type === stream.event
      && payload.facility_id === facilityId
      // An exact target is established by this socket's authorized upgrade. The
      // frame carries only facility and projection metadata.
      && (!stream.targetParam || (
        payload.entity_id === facilityId && payload.entity_type === stream.entityType
        && Array.isArray(payload.changed_fields) && payload.changed_fields.length === 1
        && payload.changed_fields[0] === stream.field
      ));
  } catch {
    return false;
  }
}

function openStream({ url, channel, facilityId, token, leaseRemaining, onInvalidate, onConnected }) {
  let socket, retryTimer, authTimer, initializationTimer;
  let refreshTimer = null;
  let stopped = false;
  let retries = 0;
  let lastRefreshAt = -Infinity;

  function stop() {
    if (stopped) return;
    stopped = true;
    onConnected(false);
    [retryTimer, authTimer, initializationTimer, refreshTimer].forEach(clearTimeout);
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = null;
      socket.close();
      socket = null;
    }
  }

  function checkAuthority() {
    if (stopped) return false;
    const remaining = leaseRemaining();
    if (!(remaining > 0)) {
      stop();
      return false;
    }
    clearTimeout(authTimer);
    authTimer = setTimeout(checkAuthority, Math.min(AUTH_CHECK_INTERVAL, remaining));
    return true;
  }

  function refresh() {
    refreshTimer = null;
    if (!checkAuthority()) return;
    lastRefreshAt = performance.now();
    onInvalidate();
  }

  function reconnect() {
    if (retries >= MAX_RETRIES) {
      stop();
      return;
    }
    retryTimer = setTimeout(connect, 1_000 * 2 ** retries);
    retries += 1;
  }

  function connect() {
    if (!checkAuthority()) return;
    let connection;
    try {
      connection = new WebSocket(url, [PROTOCOL, 'hms.jwt', token]);
    } catch {
      reconnect();
      return;
    }
    socket = connection;
    let initializedAt = null;
    initializationTimer = setTimeout(() => connection.close(), INITIAL_FRAME_TIMEOUT);
    connection.onopen = () => {
      if (connection.protocol !== PROTOCOL) connection.close();
    };
    connection.onmessage = ({ data }) => {
      if (socket !== connection || !checkAuthority() || connection.protocol !== PROTOCOL
        || !isCurrentHint(data, channel, facilityId)) return;
      const now = performance.now();
      if (initializedAt === null) {
        initializedAt = now;
        onConnected(true);
      }
      clearTimeout(initializationTimer);
      if (refreshTimer !== null) return;
      const delay = REFRESH_INTERVAL - (now - lastRefreshAt);
      if (delay > 0) refreshTimer = setTimeout(refresh, delay);
      else refresh();
    };
    connection.onclose = ({ code }) => {
      if (socket !== connection || stopped) return;
      socket = null;
      onConnected(false);
      clearTimeout(initializationTimer);
      clearTimeout(refreshTimer);
      refreshTimer = null;
      if (code === 4001 || code === 4003 || code === 1008) {
        // A scoped permission may have ended while the session itself is
        // current. Let the protected HTTP read recheck the visible selection.
        if (code === 4003 && STREAMS[channel].targetParam && checkAuthority()) onInvalidate();
        stop();
        return;
      }
      if (initializedAt !== null && performance.now() - initializedAt >= AUTH_CHECK_INTERVAL) retries = 0;
      reconnect();
    };
  }

  const unsubscribeTransport = subscribeV2ClientScope(checkAuthority);
  const unsubscribeOwner = subscribeNetworkOwner(checkAuthority);
  connect();
  return () => {
    unsubscribeTransport();
    unsubscribeOwner();
    stop();
  };
}

export function useRustRealtime(channel, enabled, invalidate, targetId) {
  const { user, isAuthenticated, sessionReady, getAccessToken, getSessionBudget } = useAuth();
  const network = useReadOnlyMode({ optional: true });
  const { isVisible } = usePageVisibility();
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  const owner = useSyncExternalStore(subscribeNetworkOwner, currentNetworkReadOwnerValue, currentNetworkReadOwnerValue);
  const config = Object.hasOwn(STREAMS, channel) ? STREAMS[channel] : null;
  const targetValid = config?.targetParam ? typeof targetId === 'string' && UUID.test(targetId) : targetId == null;
  const allowed = enabled && isVisible && config && targetValid && isRustV2ApiMode()
    && isAuthenticated && sessionReady && network?.networkConfirmed && network.canRead && owner;
  const token = allowed ? getAccessToken?.() : null;
  const facilityId = allowed ? user?.accessContext?.facility_id : null;
  const authority = allowed ? authorizationIdentity(user) : null;
  const policyVersion = network?.networkDecision?.policy_version;
  const stream = useMemo(() => token && facilityId && policyVersion != null ? {
    authority, channel, facilityId, getAccessToken, getSessionBudget, owner, policyVersion, targetId, token, transport,
  } : null,
    [authority, channel, facilityId, getAccessToken, getSessionBudget, owner, policyVersion, targetId, token, transport]);
  const currentStream = useRef(null);
  const onInvalidate = useRef(invalidate);
  const [connectedStream, setConnectedStream] = useState(null);
  useLayoutEffect(() => { onInvalidate.current = invalidate; }, [invalidate]);
  useLayoutEffect(() => {
    currentStream.current = stream;
    return () => { currentStream.current = null; };
  }, [stream]);

  useEffect(() => {
    if (!stream || typeof WebSocket !== 'function') return undefined;
    const { channel, facilityId, targetId, token } = stream;
    const url = socketUrl(channel, targetId);
    if (!url) return undefined;

    return openStream({
      url, channel, facilityId, token,
      leaseRemaining: () => currentStream.current === stream && !document.hidden ? remainingLease(stream) : 0,
      onInvalidate: () => onInvalidate.current?.(),
      onConnected: (connected) => {
        if (currentStream.current === stream) setConnectedStream(connected ? stream : null);
      },
    });
  }, [stream]);

  return stream !== null && connectedStream === stream;
}
