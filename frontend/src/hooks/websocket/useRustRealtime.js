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
import { currentFrame, STREAMS, UUID, validRealtimePatch } from './realtimeDelta';

const PROTOCOL = 'hms.realtime.v2';
const INITIAL_FRAME_TIMEOUT = 8_000;
const AUTH_CHECK_INTERVAL = 15_000;
const REFRESH_INTERVAL = 5_000;
const MAX_RETRIES = 5;

function socketUrl(channel, targetId, patches) {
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
  if (patches) url.searchParams.set('patches', 'true');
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

function openStream({ url, channel, facilityId, token, leaseRemaining, onInvalidate, onDelta, onConnected }) {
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
    let subscribedChannel = null;
    // A malformed cursor breaks continuity but cannot let an old frame replay.
    let version = null;
    let highestVersion = 0;
    lastRefreshAt = -Infinity;
    initializationTimer = setTimeout(() => connection.close(), INITIAL_FRAME_TIMEOUT);
    connection.onopen = () => {
      if (connection.protocol !== PROTOCOL) connection.close();
    };
    connection.onmessage = ({ data }) => {
      if (socket !== connection || !checkAuthority() || connection.protocol !== PROTOCOL) return;
      const frame = currentFrame(data, channel, facilityId);
      if (!frame || (subscribedChannel && frame.channel_name !== subscribedChannel)) return;
      const { payload } = frame;
      const previous = version;
      const next = Number.isSafeInteger(payload.version) && payload.version > 0 ? payload.version : null;
      if (next !== null && next <= highestVersion) return;
      if (next !== null) highestVersion = next;
      version = next;
      const now = performance.now();
      if (initializedAt === null) {
        initializedAt = now;
        subscribedChannel = frame.channel_name;
        clearTimeout(initializationTimer);
        onConnected(true);
        // Each connection starts with a fresh HTTP baseline, even when a
        // server sends a patch first. Never patch across reconnects.
        if (onDelta) {
          onInvalidate();
          return;
        }
      }
      if (refreshTimer !== null) return;
      // Versions are monotonic timestamps, not consecutive integers. The
      // server explicitly links each exact update to its preceding frame.
      if (onDelta && previous !== null && next !== null && payload.previous_version === previous
        && validRealtimePatch(channel, payload, facilityId)) {
        try {
          if (onDelta(payload) === true) return;
        } catch {
          // A rejected patch must still take the protected HTTP path.
        }
      }
      const delay = REFRESH_INTERVAL - (now - lastRefreshAt);
      if (delay > 0) refreshTimer = setTimeout(refresh, delay);
      else refresh();
    };
    connection.onclose = ({ code }) => {
      if (socket !== connection || stopped) return;
      socket = null;
      onConnected(false);
      clearTimeout(initializationTimer);
      if (code === 4001 || code === 4003 || code === 1008) {
        // A scoped permission may have ended while the session itself is
        // current. Let the protected HTTP read recheck the visible selection.
        if (code === 4003 && STREAMS[channel].targetParam && checkAuthority()) onInvalidate();
        stop();
        return;
      }
      // Do not depend on a successful reconnect to deliver a queued change.
      if (refreshTimer !== null) {
        clearTimeout(refreshTimer);
        refresh();
        if (stopped) return;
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

export function useRustRealtime(channel, enabled, invalidate, targetId, onDelta) {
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
  const patches = typeof onDelta === 'function' && channel !== 'notifications';
  const stream = useMemo(() => token && facilityId && policyVersion != null ? {
    authority, channel, facilityId, getAccessToken, getSessionBudget, owner, patches, policyVersion, targetId, token, transport,
  } : null,
    [authority, channel, facilityId, getAccessToken, getSessionBudget, owner, patches, policyVersion, targetId, token, transport]);
  const currentStream = useRef(null);
  const callbacks = useRef({ invalidate, onDelta });
  const [connectedStream, setConnectedStream] = useState(null);
  useLayoutEffect(() => { callbacks.current = { invalidate, onDelta }; }, [invalidate, onDelta]);
  useLayoutEffect(() => {
    currentStream.current = stream;
    return () => { currentStream.current = null; };
  }, [stream]);

  useEffect(() => {
    if (!stream || typeof WebSocket !== 'function') return undefined;
    const { channel, facilityId, patches, targetId, token } = stream;
    const url = socketUrl(channel, targetId, patches);
    if (!url) return undefined;

    return openStream({
      url, channel, facilityId, token,
      leaseRemaining: () => currentStream.current === stream && !document.hidden ? remainingLease(stream) : 0,
      onInvalidate: () => callbacks.current.invalidate?.(),
      onDelta: patches ? (payload) => callbacks.current.onDelta?.(payload) : null,
      onConnected: (connected) => {
        if (currentStream.current === stream) setConnectedStream(connected ? stream : null);
      },
    });
  }, [stream]);

  return stream !== null && connectedStream === stream;
}
