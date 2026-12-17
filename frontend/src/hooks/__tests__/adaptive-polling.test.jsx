import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useWardBoard } from '@/features/ward-board/hooks';
import { wardBoardApi } from '@/features/ward-board/api';
import { dashboardsApi } from '@/features/dashboards/api';
import { useDoctorDashboardLiveUpdates } from '@/features/dashboards/hooks/useDoctorDashboardLiveUpdates';
import { useFallbackPollInterval } from '@/shared/hooks/useNetworkProfile';
import { useAdminDashboardV2Summary, useMyWorkDashboard } from '../useDashboardQueries';

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ facilityCode: 'HMS' }) }));
vi.mock('@/lib/api/v2/runtime', () => ({ isRustV2ApiMode: () => true }));
vi.mock('@/features/auth/useAuthScope', () => ({ useAuthScope: () => 'scope' }));
vi.mock('@/hooks/websocket/useRustRealtime', () => ({ useRustRealtime: vi.fn() }));
vi.mock('@/features/dashboards/hooks/useDoctorDashboardLiveUpdates', () => ({ useDoctorDashboardLiveUpdates: vi.fn() }));
vi.mock('@/features/dashboards/api', () => ({ dashboardsApi: { getMyWorkDashboard: vi.fn(), getAdminDashboardV2: vi.fn() } }));
vi.mock('@/features/ward-board/api', () => ({ wardBoardApi: { getBoard: vi.fn() } }));

let client;
let connection;

function Wrapper({ children }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  vi.useFakeTimers();
  connection = new EventTarget();
  vi.stubGlobal('navigator', { connection, onLine: true });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnReconnect: false } } });
  wardBoardApi.getBoard.mockResolvedValue({ results: [] });
  dashboardsApi.getMyWorkDashboard.mockResolvedValue({});
  useDoctorDashboardLiveUpdates.mockReturnValue({ isConnected: false });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const tick = ms => act(async () => vi.advanceTimersByTimeAsync(ms));

it('preserves the active clinical deadline across link changes and allows manual refresh', async () => {
  const read = wardBoardApi.getBoard;
  const { result } = renderHook(() => useWardBoard({ view: 'by-patient' }), { wrapper: Wrapper });
  await tick(1);
  expect(result.current.isSuccess).toBe(true);
  connection.saveData = true;
  act(() => connection.dispatchEvent(new Event('change')));
  await tick(29_998);
  expect(read).toHaveBeenCalledTimes(1);
  await tick(1);
  expect(read).toHaveBeenCalledTimes(2);
  connection.effectiveType = '2g';
  act(() => connection.dispatchEvent(new Event('change')));
  await tick(29_999);
  expect(read).toHaveBeenCalledTimes(2);
  await tick(1);
  expect(read).toHaveBeenCalledTimes(3);
  await act(async () => { await result.current.refetch(); });
  expect(read).toHaveBeenCalledTimes(4);
  expect(read.mock.lastCall[1].signal).toBeInstanceOf(AbortSignal);
  navigator.onLine = false;
  act(() => window.dispatchEvent(new Event('offline')));
  await tick(240_000);
  expect(read).toHaveBeenCalledTimes(4);
  navigator.onLine = true;
  connection.saveData = false;
  connection.effectiveType = '4g';
  act(() => window.dispatchEvent(new Event('online')));
  await tick(1);
  expect(read).toHaveBeenCalledTimes(5);
  await tick(29_998);
  expect(read).toHaveBeenCalledTimes(5);
  await tick(1);
  expect(read).toHaveBeenCalledTimes(6);
});

it.each([
  { view: 'by-urgency' },
  { view: 'results' },
  { view: 'my-work' },
  { view: 'discharge' },
  { sort: 'attention' },
  { monitoring_filter: 'needs_attention' },
])('preserves the monitoring interval for %j on poor links', async filters => {
  connection.effectiveType = '2g';
  const { result } = renderHook(() => useWardBoard(filters), { wrapper: Wrapper });
  await tick(1);
  expect(result.current.isSuccess).toBe(true);
  await tick(30_000);
  expect(wardBoardApi.getBoard).toHaveBeenCalledTimes(2);
});

it('preserves separate clinical and administrative deadlines across realtime patches', async () => {
  connection.effectiveType = '3g';
  const dashboardRead = dashboardsApi.getAdminDashboardV2.mockResolvedValue({ metrics: [] });
  const boardRead = wardBoardApi.getBoard;
  renderHook(() => {
    const refetchInterval = useFallbackPollInterval(30_000);
    useAdminDashboardV2Summary({}, { refetchInterval });
    useWardBoard({ view: 'by-patient' });
  }, { wrapper: Wrapper });
  await tick(45_000);
  // Realtime patches preserve the timestamp of the last full HTTP read.
  act(() => {
    for (const { queryKey, state } of client.getQueryCache().getAll()) {
      const patch = state.data.metrics ? { meta: { realtime_freshness: true } } : { queue_last_updated: new Date().toISOString() };
      client.setQueryData(queryKey, { ...state.data, ...patch }, { updatedAt: state.dataUpdatedAt });
    }
  });
  await tick(14_999);
  expect(dashboardRead).toHaveBeenCalledTimes(1);
  expect(boardRead).toHaveBeenCalledTimes(2);
  await tick(1);
  expect(dashboardRead).toHaveBeenCalledTimes(2);
  expect(boardRead).toHaveBeenCalledTimes(3);
});

it('keeps dashboard polling off when live, and respects explicit intervals', async () => {
  connection.effectiveType = '3g';
  const read = dashboardsApi.getMyWorkDashboard;
  const { result, rerender } = renderHook(options => useMyWorkDashboard({}, options), { wrapper: Wrapper });
  await tick(1);
  expect(result.current.isSuccess).toBe(true);
  await tick(60_000);
  expect(read).toHaveBeenCalledTimes(2);
  useDoctorDashboardLiveUpdates.mockReturnValue({ isConnected: true });
  rerender({});
  await tick(120_000);
  expect(read).toHaveBeenCalledTimes(2);
  rerender({ refetchInterval: 20_000 });
  await tick(20_000);
  expect(read).toHaveBeenCalledTimes(3);
});
