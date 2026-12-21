import { focusManager, onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useRustRealtime } from '@/hooks/websocket/useRustRealtime';
import { useShellRealtimeRefresh } from '@/hooks/websocket/useShellRealtimeRefresh';
import { doctorDashboardKeys } from '@/hooks/useDoctorDashboard';
import { v2Api } from '@/lib/api/v2/client';
import { patchRustDashboardFreshness } from '../hooks/realtimePatchesLiveUpdates';
import MyWorkPage, { ClinicSnapshot } from './MyWorkPage';

const gate = vi.hoisted(() => ({ canUse: vi.fn(), hasFeatureMap: true, outpatientEncountersEnabled: true }));
vi.mock('@/features/dashboards/hooks', async () => ({
  useDashboardModuleGates: () => gate,
  useDoctorDashboard: (await import('@/hooks/useDoctorDashboard')).useDoctorDashboard,
  useDoctorDashboardLiveUpdates: () => ({ isConnected: false }),
}));
const user = {
  id: 'operator', adminAccess: { capabilities: ['dashboard.view', 'nursing.task.manage', 'patient.demographics.view'] },
  accessContext: { features: ['dashboards', 'emergency_encounters', 'emergency', 'patients'], patient_visibility: ['demographics'] },
};
vi.mock('@/features/triage/pages/TriagePage', () => ({ TriageQueuePanel: () => null }));
vi.mock('@/shared/lib/workspaceAccess', () => ({ canAccessPath: () => true }));
vi.mock('@/hooks/websocket/useRustRealtime', () => ({ useRustRealtime: vi.fn() }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ facilityCode: 'TEST', user }) }));
vi.mock('@/features/auth/useAuthScope', () => ({ useAuthScope: () => 'scope' }));
vi.mock('@/features/patients/hooks/useChronicleIntent', () => ({ useChronicleIntent: () => ({}) }));
vi.mock('@/hooks/useVisitQueries', () => ({ useVisitActions: () => ({}) }));
vi.mock('@/shared/hooks/usePageMeta', () => ({ usePageMeta: () => null }));
vi.mock('@/lib/api/v2/client', () => ({
  subscribeV2ClientScope: () => () => {},
  getV2ClientScopeKey: () => 'scope',
  v2Api: { getDashboardSnapshot: vi.fn(), getCareAreaMyWork: vi.fn() },
}));

const snapshot = {
  data: { deployment_profile: 'hospital', metrics: [{ key: 'active_patients', value: 1 }] },
  meta: { generated_at: '2026-05-22T11:00:00Z' },
};
let client;
const tick = ms => act(async () => vi.advanceTimersByTimeAsync(ms));

function mount(Page) {
  return render(<QueryClientProvider client={client}><MemoryRouter><Page /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
  vi.stubGlobal('navigator', { onLine: true, connection: { effectiveType: '2g' } });
  client = new QueryClient({ defaultOptions: { queries: {
    retry: 1, staleTime: 300_000, refetchOnWindowFocus: false, refetchOnReconnect: true,
  } } });
  gate.hasFeatureMap = true;
  gate.canUse.mockImplementation(features => features.includes('emergency_encounters'));
  v2Api.getDashboardSnapshot.mockResolvedValue(snapshot);
  v2Api.getCareAreaMyWork.mockResolvedValue({ data: {} });
});

afterEach(() => {
  cleanup();
  client.clear();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('discovers an emergency row without any socket event on a slow connection', async () => {
  const read = v2Api.getCareAreaMyWork;
  mount(MyWorkPage);
  await tick(29_999);
  expect(read).toHaveBeenCalledOnce();
  expect(screen.queryByText('No current items')).toBeInTheDocument();
  read.mockResolvedValue({ data: { emergency: { assigned_triage: [
    { id: 'waiting', patient_id: 'synthetic', patient_display_name: 'New triage row' },
  ] } } });
  await tick(2);
  expect(read).toHaveBeenCalledTimes(2);
  expect(read.mock.lastCall[0].signal).toBeInstanceOf(AbortSignal);
  expect(screen.queryByText('New triage row')).toBeInTheDocument();
});

it.each([true, false])('shows only a fresh facility count on My Work (stale: %s)', async (stale) => {
  const original = { features: user.accessContext.features, capabilities: user.adminAccess.capabilities };
  user.accessContext.features = [...original.features, 'appointments'];
  user.adminAccess.capabilities = [...original.capabilities, 'appointment.view'];
  try {
    v2Api.getDashboardSnapshot.mockResolvedValueOnce({
      data: { metrics: [{ key: 'waiting_visits', value: 4 }] },
      meta: { ...snapshot.meta, is_stale: stale },
    });
    mount(ClinicSnapshot);
    await tick(100);
    expect(screen.queryByText('4') !== null).toBe(!stale);
    expect(screen.queryByText(/Waiting count unavailable/) !== null).toBe(stale);
    expect(screen.queryByText(/No upcoming appointments/i)).not.toBeInTheDocument();
  } finally {
    user.accessContext.features = original.features;
    user.adminAccess.capabilities = original.capabilities;
  }
});

it('retains the adaptive doctor snapshot deadline after a projection hint', async () => {
  const read = v2Api.getDashboardSnapshot;
  mount(ClinicSnapshot);
  await tick(25_000);
  const key = doctorDashboardKeys.dashboard('scope');
  const facility = '10101010-0000-4000-8000-000000000001';
  const time = '2026-05-22T11:00:25Z';
  const lastRead = client.getQueryState(key).dataUpdatedAt;
  act(() => {
    expect(patchRustDashboardFreshness(client, key, {
      event_type: 'dashboard.projection_freshness', entity_type: 'dashboard_projection',
      facility_id: facility, entity_id: facility, version: 2, previous_version: 1,
      changed_fields: ['generated_at'], occurred_at: time, patch: { generated_at: time },
    }, { facility_id: facility, active_profile: 'hospital' })).toBe(true);
  });
  expect(client.getQueryState(key).dataUpdatedAt).toBe(lastRead);
  await tick(94_999);
  expect(read).toHaveBeenCalledOnce();
  await tick(1);
  expect(read).toHaveBeenCalledTimes(2);
  expect(client.getQueryData(key).meta.realtime_freshness).toBeUndefined();
});

it('pauses My Work hidden/offline reads and joins the stale recovery request', async () => {
  const read = v2Api.getCareAreaMyWork;
  mount(MyWorkPage);
  await tick(1);
  act(() => {
    focusManager.setFocused(false);
    onlineManager.setOnline(false);
  });
  await tick(125_000);
  act(() => onlineManager.setOnline(true));
  await tick(1);
  expect(read).toHaveBeenCalledOnce();
  read.mockImplementationOnce(() => new Promise(() => {}));
  act(() => focusManager.setFocused(true));
  await tick(1);
  expect(read).toHaveBeenCalledTimes(2);
  const { signal } = read.mock.lastCall[0];
  act(() => onlineManager.setOnline(false));
  act(() => onlineManager.setOnline(true));
  await tick(125_000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(signal.aborted).toBe(false);
  cleanup();
  expect(signal.aborted).toBe(true);
});

it('opens a directory-only landing without any clinical preview reads', async () => {
  gate.canUse.mockImplementation(features => features.includes('patient_registration'));
  mount(MyWorkPage);
  await tick(125_000);
  expect(screen.getByRole('link', { name: 'Open Patient Directory' })).toHaveAttribute('href', '/patients');
  expect(v2Api.getCareAreaMyWork).not.toHaveBeenCalled();
});

it('never polls disabled previews', async () => {
  gate.hasFeatureMap = false;
  mount(MyWorkPage);
  await tick(125_000);
  expect(v2Api.getCareAreaMyWork).not.toHaveBeenCalled();
});

it.each([
  ['My Work', MyWorkPage, v2Api.getCareAreaMyWork, 20],
  ['Facility waiting count', ClinicSnapshot, v2Api.getDashboardSnapshot, 5],
])('%s bounds 10 minutes of visible 2G polling without realtime', async (page, Page, read, expected) => {
  mount(Page);
  await tick(600_000);
  if (process.env.HMS_WARD_BENCHMARK === '1') console.info(JSON.stringify({ page, reads: read.mock.calls.length - 1 }));
  expect(read.mock.calls.length - 1).toBe(expected);
});

function LiveMyWork() {
  useShellRealtimeRefresh({ user, facilityCode: 'TEST', scope: 'test', visible: true });
  return <MyWorkPage />;
}

function mountLive() {
  render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={['/my-work']}><LiveMyWork /></MemoryRouter>
  </QueryClientProvider>);
  const [, enabled, refresh] = useRustRealtime.mock.calls.find(([kind]) => kind === 'dashboard');
  expect(enabled).toBe(true);
  return refresh;
}

it('replaces a pre-hint poll, coalesces slow responses and rejects the late triage result', async () => {
  const read = v2Api.getCareAreaMyWork;
  const stale = Promise.withResolvers();
  const second = Promise.withResolvers();
  const refresh = mountLive();
  await tick(1);
  read.mockReturnValueOnce(stale.promise).mockReturnValueOnce(second.promise);
  await tick(29_999);
  const old = read.mock.lastCall[0].signal;
  act(refresh);
  expect(old.aborted).toBe(true);
  const next = read.mock.lastCall[0].signal;
  await tick(5_001);
  act(refresh);
  await tick(5_001);
  act(refresh);
  expect(next.aborted).toBe(false);
  expect(read).toHaveBeenCalledTimes(3);
  read.mockResolvedValue({ data: { emergency: { assigned_triage: [
    { id: 'waiting', patient_id: 'synthetic', patient_display_name: 'Updated assignment' },
  ] } } });
  second.resolve({ data: {} });
  await tick(2);
  expect(read).toHaveBeenCalledTimes(4);
  expect(screen.getByText('Updated assignment')).toBeInTheDocument();
  stale.resolve({ data: {} });
  await tick(2);
  expect(screen.getByText('Updated assignment')).toBeInTheDocument();
});

it.each([401, 403])('stops periodic, recovery and hinted reads after a %s denial', async status => {
  const read = v2Api.getCareAreaMyWork.mockRejectedValue(Object.assign(new Error('Denied'), { status }));
  const refresh = mountLive();
  await tick(120_000);
  expect(screen.getByText('Current work unavailable')).toBeInTheDocument();
  act(() => focusManager.setFocused(false));
  act(() => focusManager.setFocused(true));
  act(refresh);
  await tick(60_000);
  expect(read).toHaveBeenCalledOnce();
});

it('retains the one-second transient GET retry after a 503 on My Work', async () => {
  const read = v2Api.getCareAreaMyWork.mockRejectedValueOnce(Object.assign(new Error('Unavailable'), { status: 503 }));
  mount(MyWorkPage);
  await tick(999);
  expect(read).toHaveBeenCalledOnce();
  await tick(2);
  expect(read).toHaveBeenCalledTimes(2);
  expect(screen.getByText('No current items')).toBeInTheDocument();
});
