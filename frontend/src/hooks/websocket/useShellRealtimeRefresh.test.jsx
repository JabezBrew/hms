import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { act, cleanup, renderHook } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dashboardSnapshotInterval } from '@/features/dashboards/hooks/realtimePatchesLiveUpdates';
import { buildMyWorkScope, careAreaKeys } from '@/features/care-areas/hooks/useCareAreaQueries';
import { dashboardKeys } from '@/hooks/useDashboardQueries';
import { doctorDashboardKeys } from '@/hooks/useDoctorDashboard';
import { useRustRealtime } from './useRustRealtime';
import { useShellRealtimeRefresh } from './useShellRealtimeRefresh';

vi.mock('./useRustRealtime', () => ({ useRustRealtime: vi.fn() }));

const user = {
  role: 'admin',
  accessContext: { facility_id: '10101010-0000-4000-8000-000000000001', active_profile: 'hospital', features: ['dashboards'] },
  adminAccess: { capabilities: ['dashboard.view'] },
};
const scope = 'authorized-session';
const today = { window: 'today' };
const summaryKey = [...dashboardKeys.adminV2Root(today), scope];
const capacityKey = [...dashboardKeys.adminV2Capacity(today), scope];
const snapshot = {
  metrics: [{ key: 'active_patients', value: 12 }],
  meta: { generated_at: '2026-05-22T11:00:00Z', stale: false, refresh_queued: false, deployment_profile: 'hospital' },
};

function update(time = '2026-05-22T11:00:25Z', version = 22) {
  return {
    event_type: 'dashboard.projection_freshness', entity_type: 'dashboard_projection',
    entity_id: user.accessContext.facility_id, facility_id: user.accessContext.facility_id,
    occurred_at: time, version, previous_version: version - 1, changed_fields: ['generated_at'],
    patch: { generated_at: time },
  };
}

let client, cleanups;

function observe(queryKey, data = snapshot) {
  const read = vi.fn().mockResolvedValue(data);
  const observer = new QueryObserver(client, {
    queryKey, queryFn: read, initialData: data,
    staleTime: 30_000, refetchInterval: dashboardSnapshotInterval(30_000),
  });
  cleanups.push(observer.subscribe(() => {}));
  return read;
}

function open(pathname = '/dashboards/admin') {
  function Wrapper({ children }) {
    return <MemoryRouter initialEntries={[pathname]}><QueryClientProvider client={client}>{children}</QueryClientProvider></MemoryRouter>;
  }
  renderHook(() => useShellRealtimeRefresh({ user, facilityCode: 'QA', scope, visible: true }), { wrapper: Wrapper });
  const [, enabled, invalidate, , patch] = useRustRealtime.mock.calls.find(([channel]) => channel === 'dashboard');
  expect(enabled).toBe(true);
  return { patch, invalidate };
}

describe('Rust dashboard snapshot events', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    cleanups = [];
  });

  afterEach(() => {
    cleanup();
    for (const unsubscribe of cleanups) unsubscribe();
    client.clear();
    vi.useRealTimers();
  });

  it.each([
    ['/', summaryKey],
    ['/dashboards/admin', summaryKey],
    ['/my-work', doctorDashboardKeys.dashboard(scope)],
  ])('patches just the active %s snapshot without refreshing totals or advancing their HTTP age', async (route, key) => {
    const other = [...key.slice(0, -1), 'other-session'];
    const read = observe(key);
    const otherRead = observe(other);
    const { patch } = open(route);
    const updatedAt = client.getQueryState(key).dataUpdatedAt;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(patch(update())).toBe(true);
    const patched = client.getQueryData(key);
    expect(patched.metrics).toBe(snapshot.metrics);
    expect(patched.meta).toEqual({
      ...snapshot.meta,
      projection_fresh_at: update().occurred_at,
      realtime_freshness: {
        event_type: 'dashboard.projection_freshness', entity_type: 'dashboard_projection',
        version: 22, occurred_at: update().occurred_at,
      },
    });
    expect(client.getQueryData(other)).toBe(snapshot);
    expect(otherRead).not.toHaveBeenCalled();
    expect(client.getQueryState(key).dataUpdatedAt).toBe(updatedAt);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(patch(update('2026-05-22T11:00:27Z', 23))).toBe(true);
    await vi.advanceTimersByTimeAsync(4_000);
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(200);
      expect(patch(update('2026-05-22T11:00:29.' + i + 'Z', 24 + i))).toBe(true);
    }
    await vi.advanceTimersByTimeAsync(199);
    expect(read).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledOnce();
    expect(client.getQueryData(key).meta).toEqual(snapshot.meta);
  });

  it('keeps each poll on schedule even when the first advisory arrives just before the deadline', async () => {
    const read = observe(summaryKey);
    const { patch } = open();
    for (let cycle = 0; cycle < 2; cycle++) {
      await vi.advanceTimersByTimeAsync(29_500);
      for (let frame = 0; frame < 5; frame++) {
        expect(patch(update(`2026-05-22T11:0${cycle}:29.${frame + 5}Z`, 22 + cycle * 5 + frame))).toBe(true);
        expect(read).toHaveBeenCalledTimes(cycle);
        await vi.advanceTimersByTimeAsync(100);
      }
      expect(read).toHaveBeenCalledTimes(cycle + 1);
    }
  });

  it('retains a stale server verdict and ignores older projections', () => {
    observe(summaryKey, { ...snapshot, meta: { ...snapshot.meta, stale: true } });
    const { patch } = open();
    expect(patch(update())).toBe(true);
    const current = client.getQueryData(summaryKey);
    expect(current.meta.stale).toBe(true);
    expect(patch(update('2026-05-22T11:00:10Z', 23))).toBe(true);
    expect(client.getQueryData(summaryKey)).toBe(current);
  });

  it('requires a mounted, successful snapshot with matching profile and a complete delta', () => {
    client.setQueryData(summaryKey, snapshot);
    const { patch } = open();
    expect(patch(update())).toBe(false);
    observe(summaryKey);
    for (const invalid of [
      { patch: undefined }, { changed_fields: ['metrics'] }, { previous_version: 22 },
      { patch: { generated_at: 'bad-date' }, occurred_at: 'bad-date' },
      { facility_id: 'other-facility' }, { entity_id: 'other-facility' },
      { patch: { ...update().patch, metrics: [] } },
    ]) expect(patch({ ...update(), ...invalid })).toBe(false);
    for (const invalid of [{ generated_at: null }, { deployment_profile: 'other-profile' }]) {
      client.setQueryData(summaryKey, { ...snapshot, meta: { ...snapshot.meta, ...invalid } });
      expect(patch(update())).toBe(false);
    }
    client.setQueryData(summaryKey, snapshot);
    void client.invalidateQueries({ queryKey: summaryKey, refetchType: 'none' });
    expect(patch(update())).toBe(false);
  });

  it('requires an exact protected read after an overlapping request without touching other owners', () => {
    const read = observe(summaryKey);
    const otherRead = observe([...summaryKey.slice(0, -1), 'other-session']);
    const { patch, invalidate } = open();
    act(() => { void client.refetchQueries({ queryKey: summaryKey }); });
    expect(patch(update())).toBe(false);
    act(invalidate);
    expect(read).toHaveBeenCalledTimes(2);
    expect(otherRead).not.toHaveBeenCalled();
  });

  it.each([
    ['summary', summaryKey],
    ['capacity', capacityKey],
  ])('replaces the first %s GET when it overlaps a projection update', async (name, key) => {
    if (name === 'capacity') observe(summaryKey);
    const latest = { revision: 2 };
    let finishOld;
    const read = vi.fn()
      .mockImplementationOnce(({ signal }) => new Promise(resolve => {
        finishOld = () => resolve({ revision: 1 });
        expect(signal.aborted).toBe(false);
      }))
      .mockResolvedValueOnce(latest);
    const observer = new QueryObserver(client, { queryKey: key, queryFn: read, refetchInterval: false });
    cleanups.push(observer.subscribe(() => {}));
    const { patch, invalidate } = open();
    expect(read).toHaveBeenCalledOnce();
    const handled = patch(update());
    expect(handled).toBe(name === 'capacity');
    if (!handled) act(invalidate);
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read.mock.calls[0][0].signal.aborted).toBe(true);
    expect(client.getQueryData(key)).toEqual(latest);
    finishOld();
    await vi.advanceTimersByTimeAsync(0);
    expect(client.getQueryData(key)).toEqual(latest);
  });

  it('keeps a separate read for expanded capacity and leaves other windows alone', () => {
    const read = observe(summaryKey);
    const capacity = observe(capacityKey, { summary: {} });
    const otherWindow = observe([...dashboardKeys.adminV2Root({ window: '7d' }), scope]);
    const { patch } = open();
    expect(patch(update())).toBe(true);
    expect(read).not.toHaveBeenCalled();
    expect(capacity).toHaveBeenCalledOnce();
    expect(otherWindow).not.toHaveBeenCalled();
  });

  it.each([true, false])('refreshes My Work separately when facility totals are mounted: %s', (expanded) => {
    const rows = { emergency: { assigned_triage: [] } };
    const key = careAreaKeys.myWork(buildMyWorkScope(user, 'QA'));
    const read = observe(key, rows);
    if (expanded) observe(doctorDashboardKeys.dashboard(scope));
    const { patch, invalidate } = open('/my-work');
    const handled = patch(update());
    expect(handled).toBe(expanded);
    if (!handled) act(invalidate);
    expect(read).toHaveBeenCalledOnce();
    expect(client.getQueryData(key)).toBe(rows);
  });
});
