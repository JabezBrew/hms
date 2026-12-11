import { act, cleanup, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { bindModeledNetworkGuard, ModeledReadOnlyModeProvider } from '@/tests/networkClockModel';
import { useRustRealtime } from './useRustRealtime';
import { useShellRealtimeRefresh } from './useShellRealtimeRefresh';

const facilityId = '10101010-0000-4000-8000-000000000001';
const user = {
  id: '10101010-0000-4000-8000-000000000002', facilityCode: 'QA',
  accessContext: { facility_id: facilityId, active_profile: 'hospital', session_version: 1, permission_version: 1, features: ['dashboards'] },
  adminAccess: { capabilities: ['dashboard.view', 'notification.view'] },
};
const decision = { policy_version: 1, access_allowed: true, read_only: true, classification: 'onsite' };
const network = { confirmed: true, decision };
let token, auth, binding, invalidate;

class Socket {
  static connections = [];
  protocol = 'hms.realtime.v2';
  close = vi.fn();
  constructor(url, protocols) {
    this.url = url;
    this.protocols = protocols;
    Socket.connections.push(this);
  }
}

function Wrapper({ children }) {
  return <AuthContext.Provider value={auth}>
    <ModeledReadOnlyModeProvider network={network}>{children}</ModeledReadOnlyModeProvider>
  </AuthContext.Provider>;
}

function hint(fields = {}, envelope = {}) {
  return { data: JSON.stringify({ message_type: 'delta', channel_name: 'facility:0123456789ab:dashboard',
    payload: { facility_id: facilityId, event_type: 'dashboard.projection_freshness', ...fields }, ...envelope }) };
}
function scopedHint(channel, event, entityType, field, fields = {}) {
  return hint({ event_type: event, entity_id: facilityId, entity_type: entityType, changed_fields: [field], ...fields },
    { channel_name: `facility:0123456789ab:${channel}` });
}
function bindOwner(value = 'modeled-current-user') {
  const next = bindModeledNetworkGuard({ transportScope: getV2ClientScopeKey(), authorityScope: authorizationIdentity(user),
    principal: { id: user.id, facility_id: facilityId }, readOwnerValue: value });
  next.update(network);
  return next;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', Socket);
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2', v2ApiBaseUrl: 'https://api.test.invalid/api/v2', wsUrl: 'wss://legacy.test.invalid' });
  __resetV2ApiClientForTests();
  Socket.connections = [];
  token = 'synthetic.token.payload';
  auth = { user, isAuthenticated: true, sessionReady: true, getAccessToken: () => token,
    getSessionBudget: () => ({ remaining: 600_000, localRemaining: 600_000, checking: false }) };
  configureV2ApiClient({ getAccessToken: auth.getAccessToken, getFacilityCode: () => user.facilityCode });
  binding = bindOwner();
  invalidate = vi.fn();
});

afterEach(() => {
  cleanup();
  binding.release();
  __resetV2ApiClientForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('uses the Rust API origin and neutral subprotocol with the token kept out of the URL', () => {
  renderHook(() => useRustRealtime('dashboard', true, invalidate), { wrapper: Wrapper });
  expect(Socket.connections).toHaveLength(1);
  const [connection] = Socket.connections;
  expect(connection.url).toBe('wss://api.test.invalid/api/v2/realtime/ws?channel_kind=dashboard&continuous=true');
  expect(connection.protocols).toEqual(['hms.realtime.v2', 'hms.jwt', token]);
  expect(connection.url).not.toContain(token);
  act(() => connection.onopen());
  expect(invalidate).not.toHaveBeenCalled();
  act(() => connection.onmessage(hint()));
  expect(invalidate).toHaveBeenCalledExactlyOnceWith();
});

it.each([
  ['ward_board', 'ward_id', 'ward_board.projection_freshness', 'ward_board_projection', 'placement_revision'],
  ['laboratory', 'order_id', 'laboratory.order_status_summary_updated', 'laboratory_order_summary', 'status'],
])('binds the %s refresh to the current exact target connection', (channel, param, event, entityType, field) => {
  const firstId = '10101010-0000-4000-8000-000000000101';
  const secondId = '10101010-0000-4000-8000-000000000102';
  const { result, rerender } = renderHook(({ target }) => useRustRealtime(channel, true, invalidate, target), {
    initialProps: { target: 'all' }, wrapper: Wrapper,
  });
  expect(Socket.connections).toHaveLength(0);
  rerender({ target: firstId });
  const [first] = Socket.connections;
  const url = new URL(first.url);
  expect(Object.fromEntries(url.searchParams)).toEqual({ channel_kind: channel, continuous: 'true', [param]: firstId });
  act(() => {
    first.onopen();
    first.onmessage(scopedHint(channel, event, entityType, field, { event_type: 'other' }));
    first.onmessage(scopedHint(channel, event, entityType, field, { entity_id: 'other' }));
  });
  expect(result.current).toBe(false);
  expect(invalidate).not.toHaveBeenCalled();
  act(() => first.onmessage(scopedHint(channel, event, entityType, field)));
  expect(result.current).toBe(true);
  expect(invalidate).toHaveBeenCalledOnce();

  const oldMessage = first.onmessage;
  rerender({ target: secondId });
  expect(result.current).toBe(false);
  expect(first.close).toHaveBeenCalledOnce();
  const second = Socket.connections[1];
  expect(new URL(second.url).searchParams.get(param)).toBe(secondId);
  act(() => oldMessage(scopedHint(channel, event, entityType, field)));
  expect(invalidate).toHaveBeenCalledOnce();
  act(() => second.onmessage(scopedHint(channel, event, entityType, field)));
  expect(result.current).toBe(true);
  expect(invalidate).toHaveBeenCalledTimes(2);
  act(() => second.onclose({ code: 1006 }));
  expect(result.current).toBe(false);
  act(() => vi.advanceTimersByTime(1_000));
  act(() => Socket.connections[2].onclose({ code: 4003 }));
  expect(invalidate).toHaveBeenCalledTimes(3);
  act(() => vi.advanceTimersByTime(40_000));
  expect(Socket.connections).toHaveLength(3);
});

it('accepts only a valid current channel and facility and coalesces bursts of invalidations', () => {
  renderHook(() => useRustRealtime('dashboard', true, invalidate), { wrapper: Wrapper });
  const [connection] = Socket.connections;
  act(() => {
    connection.onmessage(hint({ facility_id: 'other-facility' }));
    connection.onmessage(hint({ event_type: 'notifications.summary_updated' }));
    connection.onmessage(hint({}, { channel_name: 'facility:0123456789ab:notifications' }));
    connection.onmessage({ data: 'broken JSON' });
    connection.onmessage({ data: ' '.repeat(2049) });
    connection.protocol = 'hms.jwt';
    connection.onmessage(hint());
    connection.protocol = 'hms.realtime.v2';
  });
  expect(invalidate).not.toHaveBeenCalled();
  act(() => {
    connection.onmessage(hint());
    connection.onmessage(hint());
    connection.onmessage(hint());
  });
  expect(invalidate).toHaveBeenCalledTimes(1);
  act(() => vi.advanceTimersByTime(5_000));
  expect(invalidate).toHaveBeenCalledTimes(2);
});

it('closes upon changed authorization and ignores a captured callback from the prior owner', () => {
  const { rerender } = renderHook(() => useRustRealtime('dashboard', true, invalidate), { wrapper: Wrapper });
  const [connection] = Socket.connections;
  const stale = connection.onmessage;
  act(() => {
    binding.release();
    binding = bindOwner('modeled-next-owner');
  });
  expect(connection.close).toHaveBeenCalledOnce();
  expect(Socket.connections).toHaveLength(2);
  act(() => stale(hint()));
  expect(invalidate).not.toHaveBeenCalled();
  const live = Socket.connections[1];
  auth = { ...auth, sessionReady: false, isAuthenticated: false };
  rerender();
  expect(live.close).toHaveBeenCalledOnce();
});

it('stops on policy denial and retries a network drop using the current lease', () => {
  renderHook(() => useRustRealtime('dashboard', true, invalidate), { wrapper: Wrapper });
  const [connection] = Socket.connections;
  act(() => {
    connection.onclose({ code: 1006 });
    vi.advanceTimersByTime(999);
  });
  expect(Socket.connections).toHaveLength(1);
  act(() => vi.advanceTimersByTime(1));
  expect(Socket.connections).toHaveLength(2);
  act(() => {
    Socket.connections[1].onclose({ code: 4003 });
    vi.advanceTimersByTime(40_000);
  });
  expect(Socket.connections).toHaveLength(2);
  expect(invalidate).not.toHaveBeenCalled();
});

it('closes an idle socket when its monotonic local session budget expires', () => {
  const deadline = performance.now() + 300;
  auth = { ...auth, getSessionBudget: () => ({ remaining: 600_000, localRemaining: deadline - performance.now() }) };
  renderHook(() => useRustRealtime('dashboard', true, invalidate), { wrapper: Wrapper });
  const [connection] = Socket.connections;
  act(() => vi.advanceTimersByTime(300));
  expect(connection.close).toHaveBeenCalledOnce();
  expect(invalidate).not.toHaveBeenCalled();
});

it('connects both active shell channels and invalidates only their current query families', () => {
  const client = new QueryClient();
  const refresh = vi.spyOn(client, 'invalidateQueries');
  function DashboardWrapper({ children }) {
    return <Wrapper><MemoryRouter initialEntries={['/dashboard/doctor']}><QueryClientProvider client={client}>
      {children}
    </QueryClientProvider></MemoryRouter></Wrapper>;
  }
  renderHook(() => useShellRealtimeRefresh({ user, facilityCode: 'QA', scope: 'opaque-scope', visible: true, referralPreview: true }), { wrapper: DashboardWrapper });
  expect(Socket.connections).toHaveLength(2);
  const [dashboard, notifications] = Socket.connections;
  act(() => {
    dashboard.onmessage(hint());
    notifications.onmessage(hint({ event_type: 'notifications.summary_updated' }, { channel_name: 'facility:0123456789ab:notifications' }));
  });
  expect(refresh.mock.calls).toEqual([
    [{ queryKey: ['dashboards'], type: 'active' }, { cancelRefetch: false }],
    [{ queryKey: ['doctor-dashboard'], type: 'active' }, { cancelRefetch: false }],
    [{ queryKey: ['inbox'], type: 'active' }, { cancelRefetch: false }],
    [{ queryKey: ['referralNotifications', { authorizationScope: 'opaque-scope' }], type: 'active' }, { cancelRefetch: false }],
    [{ queryKey: ['referralNotificationCount', 'opaque-scope'], type: 'active' }, { cancelRefetch: false }],
  ]);
});
