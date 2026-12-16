import { focusManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, preloadV2Client } from '@/lib/api/v2/client';
import { AuthContext } from '@/lib/auth/AuthContext';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { bindModeledNetworkGuard, ModeledReadOnlyModeProvider } from '@/tests/networkClockModel';
import { useWardBoard, useWardBoardLiveUpdates, useWardBoardPatient } from './index';

const facility = 'e0000000-0000-4000-8000-000000000001';
const ward = 'e0000000-0000-4000-8000-000000000002';
const selection = { ward, view: 'by-patient' };
const network = { confirmed: true, decision: { policy_version: 1, access_allowed: true, read_only: true, classification: 'onsite' } };
const tick = ms => act(async () => vi.advanceTimersByTimeAsync(ms));
const until = timestamp => tick(timestamp - Date.now());
const reply = data => Response.json({ data, page: { has_next: false } });
const snapshot = (alerts = 0) => reply([{ ward_id: ward, critical_alert_count: alerts }]);
let client, auth, binding, sockets, read;

function bind(permissionVersion) {
  const user = { id: 'operator', facilityCode: 'QA', accessContext: { facility_id: facility, permission_version: permissionVersion } };
  auth = { user, isAuthenticated: true, sessionReady: true, getAccessToken: () => 'synthetic',
    getSessionBudget: () => ({ remaining: 600_000, localRemaining: 600_000 }) };
  binding = bindModeledNetworkGuard({
    transportScope: getV2ClientScopeKey(), authorityScope: authorizationIdentity(user),
    principal: { id: user.id, ...user.accessContext }, readOwnerValue: 'modeled-owner',
  });
  binding.update(network);
}

function Wrapper({ children }) {
  return <AuthContext.Provider value={auth}>
    <ModeledReadOnlyModeProvider network={network}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ModeledReadOnlyModeProvider>
  </AuthContext.Provider>;
}

function visibility(hidden) {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(hidden ? 'hidden' : 'visible');
  act(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
}

function online(value) {
  navigator.onLine = value;
  act(() => window.dispatchEvent(new Event(value ? 'online' : 'offline')));
}

beforeAll(async () => { await preloadV2Client(); });
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2', v2ApiBaseUrl: 'https://api.test.invalid/api/v2' });
  vi.stubGlobal('navigator', { onLine: true, connection: Object.assign(new EventTarget(), { effectiveType: '2g' }) });
  sockets = [];
  vi.stubGlobal('WebSocket', class {
    protocol = 'hms.realtime.v2';
    close = vi.fn();
    constructor() { sockets.push(this); }
  });
  read = vi.fn(async () => snapshot());
  vi.stubGlobal('fetch', read);
  __resetV2ApiClientForTests();
  configureV2ApiClient({ getAccessToken: () => 'synthetic', getFacilityCode: () => 'QA' });
  bind(1);
  client = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: false, refetchOnReconnect: true } } });
});

afterEach(() => {
  cleanup();
  client.clear();
  binding.release();
  __resetV2ApiClientForTests();
  onlineManager.setOnline(true);
  focusManager.setFocused(undefined);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('discovers a missed critical alert within 30 s despite a live ward stream, replay and weak link changes', async () => {
  const { result } = renderHook(() => {
    const board = useWardBoard(selection);
    const live = useWardBoardLiveUpdates({ filters: selection, enabled: board.isSuccess });
    return { connected: live.isConnected, alerts: board.data?.results[0].critical_alert_count };
  }, { wrapper: Wrapper });
  await tick(1);
  const hint = { data: JSON.stringify({
    message_type: 'delta', channel_name: 'facility:0123456789ab:ward_board',
    payload: { facility_id: facility, entity_id: facility, entity_type: 'ward_board_projection',
      event_type: 'ward_board.projection_freshness', version: 1 },
  }) };
  const deadline = Date.now() + 30_000;
  const first = sockets[0];
  act(() => first.onmessage(hint));
  await tick(1);
  expect(result.current).toEqual({ connected: true, alerts: 0 });
  expect(read).toHaveBeenCalledTimes(2); // Initial read and authorized socket baseline.
  read.mockResolvedValueOnce(snapshot(1));
  await tick(20_000);
  navigator.connection.effectiveType = '3g';
  act(() => {
    navigator.connection.dispatchEvent(new Event('change'));
    first.onmessage(hint);
  });
  await until(deadline - 1);
  expect(read).toHaveBeenCalledTimes(2);
  await tick(1);
  expect(read).toHaveBeenCalledTimes(3);
  await tick(1);
  expect(result.current).toEqual({ connected: true, alerts: 1 });

  act(() => first.onclose({ code: 1006 }));
  await tick(1_000);
  expect(result.current.connected).toBe(false);
  expect(sockets).toHaveLength(2);
  act(() => first.onmessage(hint));
  await tick(1);
  expect(read).toHaveBeenCalledTimes(3);
  act(() => sockets[1].onmessage(hint));
  await tick(1);
  expect(read).toHaveBeenCalledTimes(4);
  expect(result.current).toEqual({ connected: true, alerts: 0 });
});

it('does not dispatch on a hidden reconnect and runs one overdue read when visible, even on a stalled link', async () => {
  const { result } = renderHook(() => useWardBoard(selection), { wrapper: Wrapper });
  await tick(1);
  expect(result.current.data.results[0].critical_alert_count).toBe(0);
  visibility(true);
  online(false);
  await tick(70_000);
  online(true);
  await tick(35_000);
  expect(read).toHaveBeenCalledOnce();
  const pending = Promise.withResolvers();
  read.mockReturnValueOnce(pending.promise);
  visibility(false);
  await tick(1);
  expect(read).toHaveBeenCalledTimes(2);
  const { signal } = read.mock.lastCall[1];
  await tick(65_000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(signal.aborted).toBe(false);
  const deadline = Date.now() + 30_000;
  pending.resolve(snapshot(1));
  await tick(1);
  expect(result.current.data.results[0].critical_alert_count).toBe(1);
  await until(deadline - 1);
  expect(read).toHaveBeenCalledTimes(2);
  await tick(1);
  expect(read).toHaveBeenCalledTimes(3);
});

it('does not reset a fresh board deadline after a brief disconnection', async () => {
  renderHook(() => useWardBoard(selection), { wrapper: Wrapper });
  await tick(5_000);
  online(false);
  await tick(5_000);
  online(true);
  await tick(19_999);
  expect(read).toHaveBeenCalledOnce();
  await tick(1);
  expect(read).toHaveBeenCalledTimes(2);
});

it('waits for focus before resuming and backs off a failed read until the next interval', async () => {
  const { result } = renderHook(() => useWardBoard(selection), { wrapper: Wrapper });
  await tick(1);
  expect(result.current.isError).toBe(false);
  act(() => focusManager.setFocused(false));
  await tick(60_000);
  expect(read).toHaveBeenCalledOnce();
  read.mockRejectedValueOnce(new TypeError('Unavailable'));
  const retryAt = Date.now() + 30_000;
  act(() => focusManager.setFocused(true));
  await tick(1);
  expect(result.current.isError).toBe(true);
  await until(retryAt - 1);
  expect(read).toHaveBeenCalledTimes(2);
  await tick(2);
  expect(read).toHaveBeenCalledTimes(3);
  expect(result.current.isError).toBe(false);
});

it('refreshes only the open task drawer on return without adding a foreground polling loop', async () => {
  read.mockImplementation(async () => reply([]));
  const { result, unmount } = renderHook(() => useWardBoardPatient('synthetic', { admissionId: 'case' }), { wrapper: Wrapper });
  await tick(90_000);
  expect(result.current.isSuccess).toBe(true);
  expect(read).toHaveBeenCalledOnce();
  visibility(true);
  await tick(60_000);
  visibility(false);
  await tick(1);
  expect(read).toHaveBeenCalledTimes(2);
  unmount();
  visibility(true);
  await tick(60_000);
  visibility(false);
  await tick(1);
  expect(read).toHaveBeenCalledTimes(2);
});

it.each(['permission', 'ward'])('cancels the old poll on a %s change and ignores a late response', async change => {
  const { result, rerender } = renderHook(filters => useWardBoard(filters), { initialProps: selection, wrapper: Wrapper });
  await tick(1);
  expect(result.current.data.results[0].critical_alert_count).toBe(0);
  const pending = Promise.withResolvers();
  read.mockReturnValueOnce(pending.promise);
  await tick(29_999);
  expect(read).toHaveBeenCalledTimes(2);
  const { signal } = read.mock.lastCall[1];
  const next = change === 'ward' ? { ...selection, ward: 'e0000000-0000-4000-8000-000000000003' } : selection;
  read.mockImplementation(async () => reply([{ ward_id: next.ward, critical_alert_count: 2 }]));
  act(() => {
    if (change === 'permission') bind(2);
    rerender(next);
  });
  expect(signal.aborted).toBe(true);
  expect(result.current.data).toBeUndefined();
  await tick(1);
  expect(result.current.data.results[0].critical_alert_count).toBe(2);
  pending.resolve(snapshot(1));
  await tick(1);
  expect(result.current.data.results[0].critical_alert_count).toBe(2);
  await tick(30_000);
  expect(read).toHaveBeenCalledTimes(4);
  expect(new URL(read.mock.lastCall[0]).searchParams.get('ward_id')).toBe(next.ward);
});
