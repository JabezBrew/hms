import { createHash } from 'node:crypto';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ReadOnlyModeProvider } from '@/contexts/ReadOnlyModeContext';
import { AuthContext } from '@/lib/auth/AuthContext';
import { queryClient } from '@/lib/react-query';
import {
  __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, preloadV2Client,
} from '@/lib/api/v2/client';
import { bindNetworkAccessGuard } from '@/lib/api/v2/networkAccessGuard';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { getNetworkProfile, subscribeNetworkProfile } from '@/shared/lib/networkProfile';
import { modelNetworkBudget } from '@/tests/networkClockModel';
import { getBoardSummary } from '../components/wardBoardUtils';
import { useWardBoard, useWardBoardLiveUpdates } from './index';

const facility = 'e0000000-0000-4000-8000-000000000001';
const ward = 'e0000000-0000-4000-8000-000000000002';
const row = { ward_id: ward, admission_id: 'e0000000-0000-4000-8000-000000000003', patient_id: 'synthetic' };
const user = { id: 'operator', facilityCode: 'QA', accessContext: { facility_id: facility } };
const auth = {
  user, isAuthenticated: true, sessionReady: true, getAccessToken: () => 'synthetic',
  getSessionBudget: () => ({ remaining: 900_000, localRemaining: 900_000 }),
};
const advance = ms => act(async () => vi.advanceTimersByTimeAsync(ms));
const report = metrics => {
  if (process.env.HMS_WARD_BENCHMARK === '1') console.info(JSON.stringify(metrics));
};
let client, binding, network, socket;

beforeAll(async () => { await preloadV2Client(); });
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2', v2ApiBaseUrl: 'https://api.test.invalid/api/v2' });
  vi.stubGlobal('navigator', { connection: new EventTarget(), onLine: true });
  // Keep digest work on the simulated clock, including private revalidation.
  vi.stubGlobal('crypto', { subtle: { digest: async (_, bytes) => createHash('sha256').update(bytes).digest() } });
  vi.stubGlobal('WebSocket', class {
    protocol = 'hms.realtime.v2';
    constructor() { socket = this; }
    close() {}
  });
  const stop = subscribeNetworkProfile(() => {});
  window.dispatchEvent(new Event('online'));
  stop();
  __resetV2ApiClientForTests();
  configureV2ApiClient({ getAccessToken: auth.getAccessToken, getFacilityCode: () => user.facilityCode });
  binding = bindNetworkAccessGuard({
    transportScope: getV2ClientScopeKey(), authorityScope: authorizationIdentity(user),
    principal: { id: user.id, facility_id: facility }, readOwnerValue: 'synthetic-owner',
  });
  network = { confirmed: true, decision: modelNetworkBudget({
    access_allowed: true, policy_version: 1, read_only: true, classification: 'onsite',
  }, 900_000) };
  binding.update(network);
  client = new QueryClient({ defaultOptions: queryClient.getDefaultOptions() });
});

afterEach(() => {
  cleanup();
  client.clear();
  binding.release();
  __resetV2ApiClientForTests();
  socket = null;
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function sendHint(version) {
  act(() => socket.onmessage({ data: JSON.stringify({
    message_type: 'delta', channel_name: 'facility:0123456789ab:ward_board',
    payload: {
      event_type: 'ward_board.projection_freshness', version, entity_type: 'ward_board_projection',
      facility_id: facility, entity_id: facility, changed_fields: ['placement_revision'],
    },
  }) }));
}

// Only the HTTP and socket peers are simulated. Count dispatches before
// awaiting headers, including any aborted or overlapping requests.
async function mount({ link, delay = 0, view = 'by-patient', stream = 'off' }) {
  navigator.connection.effectiveType = link;
  const filters = { ward, view, page: 1, page_size: 25 };
  const counts = { reads: 0, other: 0, unchanged: 0 };
  let alert = 0;
  vi.stubGlobal('fetch', async (url, { method, headers }) => {
    if (method !== 'GET' || new URL(url).pathname !== '/api/v2/wards/board') {
      counts.other++;
      throw new Error('Unexpected dispatch');
    }
    counts.reads++;
    const snapshot = alert;
    const etag = snapshot ? 'W/"1111111111111111"' : 'W/"0000000000000000"';
    const options = { headers: { etag, 'cache-control': 'private, no-cache' } };
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    if (headers['If-None-Match'] === etag) {
      counts.unchanged++;
      return new Response(null, { ...options, status: 304 });
    }
    const data = !snapshot && view === 'by-urgency' ? []
      : [{ ...row, active_alert_count: snapshot, critical_alert_count: snapshot }];
    return Response.json({ data, page: { limit: 25, has_next: false } }, options);
  });
  const { result } = renderHook(() => {
    const board = useWardBoard(filters);
    const live = useWardBoardLiveUpdates({ filters, enabled: stream !== 'off' && board.isSuccess });
    const critical = board.isSuccess && getBoardSummary(board.data, board.data.results).criticalSafety;
    return { critical, connected: live.isConnected };
  }, { wrapper: ({ children }) => (
    <AuthContext.Provider value={auth}>
      <ReadOnlyModeProvider network={network}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </ReadOnlyModeProvider>
    </AuthContext.Provider>
  ) });
  await advance(delay + 1);
  expect(result.current.critical).toBe(0);
  if (stream !== 'off') {
    act(() => socket.onopen());
    sendHint(1);
    await advance(delay + 1);
    expect(result.current.connected).toBe(true);
  }
  // Exclude both the initial HTTP read and any subscription baseline.
  expect(counts.reads).toBe(stream === 'off' ? 1 : 2);
  counts.reads = counts.unchanged = 0;
  alert = 1;
  return { counts, result };
}

it.each([
  { link: '4g' },
  { link: '3g' },
  { link: '2g' },
  { link: '2g', view: 'by-urgency' },
  { link: '4g', delay: 850 },
  { link: '2g', stream: 'silent' },
  { link: '2g', stream: 'hint' },
])('measures ten foreground minutes and a new critical alert %j', async scenario => {
  const { counts, result } = await mount(scenario);
  if (scenario.delay) expect(getNetworkProfile()).toBe('poor');
  const started = Date.now();
  const delivered = scenario.stream === 'hint';
  if (delivered) sendHint(2);
  // Flush React at each timer until the mounted summary actually changes.
  for (let i = 0; i < 32 && result.current.critical === 0; i++) {
    await act(async () => vi.advanceTimersToNextTimerAsync());
  }
  expect(result.current.critical).toBe(1);
  const observedMs = Date.now() - started;
  await advance(600_000 - observedMs);
  report({ ...scenario, ...counts, observedMs });
  const reads = (scenario.delay ? 19 : 20) + Number(delivered);
  expect(counts).toEqual({ reads, other: 0, unchanged: reads - 1 });
  expect(observedMs).toBeLessThanOrEqual(delivered ? 1 : 30_001 + (scenario.delay ?? 0));
  expect(result.current.critical).toBe(1);
  if (scenario.stream) expect(result.current.connected).toBe(true);
});

it('measures hidden, offline and resume dispatches without a catch-up burst', async () => {
  const { counts, result } = await mount({ link: '2g' });
  const hidden = vi.spyOn(document, 'hidden', 'get');
  const state = vi.spyOn(document, 'visibilityState', 'get');
  function setHidden(value) {
    hidden.mockReturnValue(value);
    state.mockReturnValue(value ? 'hidden' : 'visible');
    act(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
  }
  setHidden(true);
  await advance(120_000);
  const hiddenReads = counts.reads;
  navigator.onLine = false;
  act(() => window.dispatchEvent(new Event('offline')));
  await advance(120_000);
  const offlineReads = counts.reads - hiddenReads;
  navigator.onLine = true;
  act(() => window.dispatchEvent(new Event('online')));
  await advance(1_000);
  const hiddenReconnect = counts.reads - hiddenReads - offlineReads;
  setHidden(false);
  await advance(1_000);
  const resumed = counts.reads - hiddenReads - offlineReads - hiddenReconnect;
  report({ hiddenReads, offlineReads, hiddenReconnect, resumed, other: counts.other });
  expect({ hiddenReads, offlineReads, hiddenReconnect, resumed, other: counts.other }).toEqual({
    hiddenReads: 0, offlineReads: 0, hiddenReconnect: 0, resumed: 1, other: 0,
  });
  expect(result.current.critical).toBe(1);
});
