import { act, cleanup, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { dashboardKeys, useAdminDashboardV2Summary } from '@/hooks/useDashboardQueries';
import { AuthContext } from '@/lib/auth/AuthContext';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, preloadV2Client } from '@/lib/api/v2/client';
import { queryClient } from '@/lib/react-query';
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
    [{ queryKey: ['doctor-dashboard', 'opaque-scope'], type: 'active', exact: true }, { cancelRefetch: true }],
    [{ queryKey: ['inbox'], type: 'active' }, { cancelRefetch: false }],
    // No mounted preview queries to invalidate.
  ]);
});

const at = '2026-12-16T11:00:00.123456Z';
const targetId = '10101010-0000-4000-8000-000000000101';
const dashboardHint = {
  entity_type: 'dashboard_projection', entity_id: facilityId,
  version: 45, changed_fields: ['generated_at'], occurred_at: at,
};
const dashboardUpdate = {
  ...dashboardHint, previous_version: 45, version: 79, patch: { generated_at: at },
};

it('drops a queued Ward burst while hidden and accepts only the new subscription on return', () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get');
  const hidden = vi.spyOn(document, 'hidden', 'get');
  function show(visible) {
    visibility.mockReturnValue(visible ? 'visible' : 'hidden');
    hidden.mockReturnValue(!visible);
    act(() => { document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); });
  }
  const board = version => scopedHint('ward_board', 'ward_board.projection_freshness',
    'ward_board_projection', 'placement_revision', { version });
  const { result } = renderHook(() => useRustRealtime('ward_board', true, invalidate, targetId, () => false),
    { wrapper: Wrapper });
  const [first] = Socket.connections;
  const delayed = first.onmessage;
  act(() => {
    for (let i = 1; i <= 100; i++) first.onmessage(board(i));
  });
  // One subscription baseline and one leading refresh for the burst.
  expect(invalidate).toHaveBeenCalledTimes(2);
  expect(result.current).toBe(true);
  show(false);
  expect(first.close).toHaveBeenCalledOnce();
  expect(result.current).toBe(false);
  act(() => {
    delayed(board(101));
    vi.advanceTimersByTime(120_000);
  });
  expect(Socket.connections).toHaveLength(1);
  expect(invalidate).toHaveBeenCalledTimes(2);
  show(true);
  expect(Socket.connections).toHaveLength(2);
  const second = Socket.connections[1];
  act(() => {
    second.onopen();
    delayed(board(102));
  });
  expect(result.current).toBe(false);
  expect(invalidate).toHaveBeenCalledTimes(2);
  act(() => {
    second.onmessage(board(1));
    delayed(board(103));
    vi.advanceTimersByTime(5_000);
  });
  expect(result.current).toBe(true);
  expect(invalidate).toHaveBeenCalledTimes(3);
});

const snapshot = value => Response.json({
  data: { deployment_profile: 'hospital', generated_at: at, metrics: [{ key: 'waiting_visits', value }] },
});
const tick = ms => act(async () => vi.advanceTimersByTimeAsync(ms));

async function mountDashboard(read) {
  await preloadV2Client();
  vi.stubGlobal('fetch', read);
  const client = new QueryClient({ defaultOptions: queryClient.getDefaultOptions() });
  const scope = 'opaque-scope';
  const filters = { window: 'today' };
  const queryKey = [...dashboardKeys.adminV2Root(filters), scope];
  auth = { ...auth, facilityCode: user.facilityCode };
  function DashboardWrapper({ children }) {
    return <Wrapper><MemoryRouter initialEntries={['/dashboards/admin']}><QueryClientProvider client={client}>
      {children}
    </QueryClientProvider></MemoryRouter></Wrapper>;
  }
  renderHook(() => {
    useShellRealtimeRefresh({ user, facilityCode: user.facilityCode, scope, visible: true });
    return useAdminDashboardV2Summary(filters, { queryKey });
  }, { wrapper: DashboardWrapper });
  await tick(0);
  const [first] = Socket.connections;
  act(() => first.onmessage(hint(dashboardHint)));
  await tick(0);
  return { first, value: () => client.getQueryData(queryKey).metrics[0].value };
}

it('supersedes a dashboard reconnect read once when the socket rejoins and ignores the late response', async () => {
  const pending = Promise.withResolvers();
  const read = vi.fn().mockResolvedValueOnce(snapshot(1)).mockResolvedValueOnce(snapshot(2))
    .mockReturnValueOnce(pending.promise).mockImplementation(() => Promise.resolve(snapshot(4)));
  const { first, value } = await mountDashboard(read);
  const delayed = first.onmessage;
  await tick(11_000);
  expect(value()).toBe(2);
  act(() => {
    window.dispatchEvent(new Event('offline'));
    first.onclose({ code: 1006 });
    window.dispatchEvent(new Event('online'));
  });
  await tick(1_000);
  expect(read).toHaveBeenCalledTimes(3);
  const { signal } = read.mock.lastCall[1];
  expect(signal.aborted).toBe(false);
  const second = Socket.connections.at(-1);
  act(() => {
    second.onmessage(hint(dashboardUpdate));
    delayed(hint(dashboardUpdate));
  });
  await tick(0);
  expect(signal.aborted).toBe(true);
  expect(value()).toBe(4);
  pending.resolve(snapshot(3));
  await tick(5_000);
  expect(read).toHaveBeenCalledTimes(4);
  expect(value()).toBe(4);
});

it('continues dashboard polling when a reconnect stays silent after the opening deadline', async () => {
  const read = vi.fn().mockResolvedValueOnce(snapshot(1)).mockResolvedValueOnce(snapshot(2))
    .mockImplementation(() => Promise.resolve(snapshot(3)));
  const { first, value } = await mountDashboard(read);
  act(() => first.onclose({ code: 1006 }));
  await tick(1_000);
  const second = Socket.connections.at(-1);
  act(() => second.onopen());
  await tick(28_999);
  expect(second.close).toHaveBeenCalledOnce();
  expect(read).toHaveBeenCalledTimes(2);
  expect(value()).toBe(2);
  await tick(1);
  expect(read).toHaveBeenCalledTimes(3);
  expect(value()).toBe(3);
});

it('opts in only with a patch handler and applies ordered frames immediately using the current callback', () => {
  const original = vi.fn();
  const current = vi.fn(() => true);
  const { rerender } = renderHook(({ patch }) => useRustRealtime('dashboard', true, invalidate, undefined, patch), {
    initialProps: { patch: original }, wrapper: Wrapper,
  });
  const [connection] = Socket.connections;
  expect(new URL(connection.url).searchParams.get('patches')).toBe('true');
  act(() => connection.onmessage(hint(dashboardHint)));
  expect(invalidate).toHaveBeenCalledOnce();
  rerender({ patch: current });
  expect(Socket.connections).toHaveLength(1);
  act(() => {
    connection.onmessage(hint(dashboardUpdate));
    connection.onmessage(hint(dashboardUpdate)); // replay
    connection.onmessage(hint(dashboardHint)); // older version
    connection.onmessage(hint({ ...dashboardUpdate, previous_version: 79, version: 81 }));
    vi.advanceTimersByTime(5_000);
  });
  expect(original).not.toHaveBeenCalled();
  expect(current).toHaveBeenCalledTimes(2);
  expect(current).toHaveBeenNthCalledWith(1, { ...dashboardUpdate, facility_id: facilityId, event_type: 'dashboard.projection_freshness' });
  expect(invalidate).toHaveBeenCalledOnce();
});

it.each([
  ['missing predecessor', { previous_version: undefined }],
  ['gap', { previous_version: 44 }],
  ['unsafe integer', { version: Number.MAX_SAFE_INTEGER + 1 }],
  ['string version', { version: '79' }],
  ['legacy hint', { previous_version: undefined, patch: undefined }],
  ['unexpected changed field', { changed_fields: ['generated_at', 'totals'] }],
  ['missing patch', { patch: null }],
  ['unrecognized patch field', { patch: { generated_at: at, other: true } }],
  ['unrecognized envelope field', { extra: 'unsupported' }],
  ['inconsistent timestamp', { patch: { generated_at: '2026-12-12T12:00:00Z' } }],
  ['invalid timestamp', { occurred_at: 'bad', patch: { generated_at: 'bad' } }],
  ['impossible date', { occurred_at: '2026-02-30T12:00:00Z', patch: { generated_at: '2026-02-30T12:00:00Z' } }],
])('invalidates instead of passing an unsafe patch to the consumer (%s)', (_, overrides) => {
  const apply = vi.fn(() => true);
  renderHook(() => useRustRealtime('dashboard', true, invalidate, undefined, apply), { wrapper: Wrapper });
  const [connection] = Socket.connections;
  act(() => {
    connection.onmessage(hint(dashboardHint));
    connection.onmessage(hint({ ...dashboardUpdate, ...overrides }));
  });
  expect(apply).not.toHaveBeenCalled();
  expect(invalidate).toHaveBeenCalledTimes(2);
});

it('coalesces unhandled changes, including callback errors and subsequent frames awaiting HTTP refresh', () => {
  const apply = vi.fn(() => true).mockReturnValueOnce(false).mockImplementationOnce(() => { throw Error(); });
  renderHook(() => useRustRealtime('dashboard', true, invalidate, undefined, apply), { wrapper: Wrapper });
  const [connection] = Socket.connections;
  act(() => {
    connection.onmessage(hint(dashboardHint));
    connection.onmessage(hint(dashboardUpdate));
    connection.onmessage(hint({ ...dashboardUpdate, previous_version: 79, version: 81 }));
    connection.onmessage(hint({ ...dashboardUpdate, previous_version: 81, version: 82 }));
  });
  expect(apply).toHaveBeenCalledTimes(2);
  expect(invalidate).toHaveBeenCalledTimes(2);
  act(() => vi.advanceTimersByTime(5_000));
  expect(invalidate).toHaveBeenCalledTimes(3);
});

it('does not patch across a different channel, reconnect, stale socket or changed read owner', () => {
  const apply = vi.fn(() => true);
  renderHook(() => useRustRealtime('dashboard', true, invalidate, undefined, apply), { wrapper: Wrapper });
  const [first] = Socket.connections;
  const oldMessage = first.onmessage;
  act(() => {
    first.onmessage(hint(dashboardHint));
    first.onmessage(hint(dashboardUpdate, { channel_name: 'facility:ab1234567890:dashboard' }));
    first.onmessage(hint({ ...dashboardUpdate, facility_id: targetId }));
    first.onclose({ code: 1006 });
    vi.advanceTimersByTime(1_000);
    oldMessage(hint(dashboardUpdate));
  });
  expect(invalidate).toHaveBeenCalledOnce();
  const secondMessage = Socket.connections[1].onmessage;
  act(() => secondMessage(hint(dashboardUpdate)));
  expect(invalidate).toHaveBeenCalledTimes(2);
  act(() => {
    binding.release();
    binding = bindOwner('next');
  });
  act(() => secondMessage(hint({ ...dashboardUpdate, previous_version: 79, version: 81 })));
  expect(apply).not.toHaveBeenCalled();
});

it('preserves replay protection after an unversioned fallback and requires a fresh predecessor', () => {
  const apply = vi.fn(() => true);
  renderHook(() => useRustRealtime('dashboard', true, invalidate, undefined, apply), { wrapper: Wrapper });
  const [connection] = Socket.connections;
  act(() => {
    connection.onmessage(hint(dashboardHint));
    connection.onmessage(hint(dashboardUpdate));
    connection.onmessage(hint());
    vi.advanceTimersByTime(5_000);
    connection.onmessage(hint(dashboardHint));
    connection.onmessage(hint(dashboardUpdate));
  });
  expect(apply).toHaveBeenCalledOnce();
  expect(invalidate).toHaveBeenCalledTimes(2);
  act(() => connection.onmessage(hint({ ...dashboardUpdate, previous_version: 79, version: 80 })));
  expect(apply).toHaveBeenCalledOnce();
  expect(invalidate).toHaveBeenCalledTimes(3);
  act(() => connection.onmessage(hint({ ...dashboardUpdate, previous_version: 80, version: 81 })));
  expect(apply).toHaveBeenCalledTimes(2);
});

it('cancels a queued fallback before the next owner can receive it', () => {
  const apply = vi.fn(() => false);
  renderHook(() => useRustRealtime('dashboard', true, invalidate, undefined, apply), { wrapper: Wrapper });
  const [connection] = Socket.connections;
  act(() => {
    connection.onmessage(hint(dashboardHint));
    connection.onmessage(hint(dashboardUpdate));
    connection.onmessage(hint({ ...dashboardUpdate, previous_version: 79, version: 80 }));
    binding.release();
    binding = bindOwner('changed-owner');
    vi.advanceTimersByTime(6_000);
  });
  expect(connection.close).toHaveBeenCalledOnce();
  expect(invalidate).toHaveBeenCalledTimes(2);
});

const lab = fields => scopedHint('laboratory', 'laboratory.order_status_summary_updated',
  'laboratory_order_summary', 'status', { occurred_at: at, ...fields });

function queueLabRefresh() {
  renderHook(() => useRustRealtime('laboratory', true, invalidate, targetId, () => true), { wrapper: Wrapper });
  const [connection] = Socket.connections;
  act(() => {
    connection.onmessage(lab({ version: 45 }));
    connection.onmessage(lab({ version: 46 }));
    connection.onmessage(lab({ version: 47 }));
  });
  expect(invalidate).toHaveBeenCalledTimes(2);
  return connection;
}

it('flushes a queued refresh once if the transport disconnects and the next socket stays silent', () => {
  const connection = queueLabRefresh();
  act(() => connection.onclose({ code: 1006 }));
  expect(invalidate).toHaveBeenCalledTimes(3);
  act(() => vi.advanceTimersByTime(6_000));
  expect(Socket.connections).toHaveLength(2);
  expect(invalidate).toHaveBeenCalledTimes(3);
});

it.each([4001, 4003, 1008])('preserves terminal close handling with queued changes (%i)', code => {
  const connection = queueLabRefresh();
  act(() => {
    connection.onclose({ code });
    vi.advanceTimersByTime(6_000);
  });
  expect(Socket.connections).toHaveLength(1);
  // The targeted permission denial alone needs a protected HTTP recheck.
  expect(invalidate).toHaveBeenCalledTimes(code === 4003 ? 3 : 2);
});

it('discards queued changes on transport failure after authority expires', () => {
  const connection = queueLabRefresh();
  token = null;
  act(() => {
    connection.onclose({ code: 1006 });
    vi.advanceTimersByTime(6_000);
  });
  expect(Socket.connections).toHaveLength(1);
  expect(invalidate).toHaveBeenCalledTimes(2);
});

it('accepts only the canonical status summary on a bound lab socket', () => {
  const apply = vi.fn(() => true);
  renderHook(() => useRustRealtime('laboratory', true, invalidate, targetId, apply), { wrapper: Wrapper });
  const [connection] = Socket.connections;
  act(() => {
    connection.onmessage(lab({ version: 45 }));
    connection.onmessage(lab({ previous_version: 45, version: 46, patch: { status: 'specimen_collected' } }));
    connection.onmessage(lab({ previous_version: 46, version: 47, patch: { status: 'unrecognized' } }));
  });
  expect(apply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ patch: { status: 'specimen_collected' } }));
  expect(invalidate).toHaveBeenCalledTimes(2);
});

it('patches linked ward counters and tasks but invalidates for placement changes and invalid aggregates', () => {
  const apply = vi.fn(() => true);
  const board = fields => scopedHint('ward_board', 'ward_board.projection_freshness',
    'ward_board_projection', 'placement_revision', { occurred_at: at, ...fields });
  const counts = {
    admission_key: 'a'.repeat(64), placement_revision: 2,
    open_tasks: 1, overdue: 1, next_nursing_task_due_at: at, last_updated: at,
  };
  const fields = ['open_tasks', 'overdue', 'next_nursing_task_due_at', 'last_updated'];
  const queue = { event_type: 'ward_board.queue_status_updated', changed_fields: fields };
  renderHook(() => useRustRealtime('ward_board', true, invalidate, targetId, apply), { wrapper: Wrapper });
  const [connection] = Socket.connections;
  act(() => {
    connection.onmessage(board({ version: 45 }));
    connection.onmessage(board({ ...queue, version: 47, previous_version: 45, patch: counts }));
    connection.onmessage(board({
      event_type: 'ward_board.task_state_changed', entity_type: 'ward_board_task',
      changed_fields: ['status', ...fields], version: 48, previous_version: 47,
      patch: { ...counts, task_id: '10101010-0000-4000-8000-000000000201', status: 'completed' },
    }));
    connection.onmessage(board({ version: 49 }));
    vi.advanceTimersByTime(5_000);
    connection.onmessage(board({ ...queue, version: 50, previous_version: 49, patch: { ...counts, overdue: 2 } }));
  });
  expect(apply).toHaveBeenCalledTimes(2);
  expect(invalidate).toHaveBeenCalledTimes(3);
});
