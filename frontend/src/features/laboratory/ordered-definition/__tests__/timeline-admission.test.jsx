// UNRUN real-hook controls. Real provider/query/network-clock paths with only
// synthetic HTTP replies; no native authorization or persistence claim.
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { usePatientChronicleStartup } from '@/features/patients/hooks/usePatientQueries';
import { useChronicleTimelineData } from '@/features/patients/chronicle/useChronicleTimelineData';
import { createClockHarness, json } from './clockHarness';
import { captured, ids, result } from './fixtures';
import { observationAdmitted, observationAdmissionIdentity } from '../readScope';

let harness, timelineReads;
const fixedGeneratedAt = '2026-11-04T12:05:00Z';
const page = (rows, next = null) => ({ data: rows, page: { limit: 20, has_next: next !== null, next_cursor: next } });
const entry = id => ({ id, entry_id: id, type: 'lab_result', entry_type: 'lab_result', timestamp: '2026-05-01T09:00:00Z', title: 'Synthetic result', data: { ...result(captured()), id } });
beforeEach(async () => {
  timelineReads = [];
  harness = await createClockHarness((url) => {
    const address = new URL(url);
    if (address.pathname.endsWith('/chronicle')) return json({ generated_at: fixedGeneratedAt, patient: { id: ids[1], patient_code: 'SYNTHETIC-28', display_name: 'Synthetic patient' }, active_context: {},
      lab_results: [result()], summaries: { labs: [result()] }, timeline: page([entry(ids[3])], 'synthetic-next-2') });
    if (address.pathname.endsWith('/chronicle/timeline')) {
      const cursor = address.searchParams.get('cursor'); timelineReads.push(cursor);
      return cursor === null
        ? json([entry(ids[3])], { limit: 20, has_next: true, next_cursor: 'synthetic-next-2' })
        : json([entry(ids[7])], { limit: 20, has_next: false, next_cursor: null });
    }
    throw new Error('Unexpected synthetic route category');
  });
});
afterEach(() => { cleanup(); harness?.dispose(); });

function useTimeline({ enabled, id = ids[1] }) {
  const startup = usePatientChronicleStartup(id);
  const timeline = useChronicleTimelineData({ activeFilter: 'all', canFetchClinical: enabled, chronicleContext: startup.data,
    debouncedSearch: '', isWardRoundMode: false, patientId: id, resolvedVisitScope: 'all', rustV2Mode: true, selectedEncounterId: null });
  return { startup, timeline };
}
it('displays a genuinely admitted startup seed without auto-fetching, then pages through the independent API', async () => {
  const view = renderHook(useTimeline, { initialProps: { enabled: true }, wrapper: harness.Wrapper });
  await waitFor(() => expect(view.result.current.timeline.timelineDisplayData?.pages).toHaveLength(1));
  expect(timelineReads).toEqual([]);
  await act(async () => { await view.result.current.timeline.fetchNextPage(); });
  await waitFor(() => expect(view.result.current.timeline.timelineDisplayData?.pages).toHaveLength(2));
  expect(timelineReads).toEqual(['synthetic-next-2']);
  expect(view.result.current.timeline.timelineDisplayData.pages[1].results[0].data.ordered_definition).toEqual(captured());
});
it('masks retained pages when clinical admission closes without changing the user/resource, including manual stale callbacks', async () => {
  const view = renderHook(useTimeline, { initialProps: { enabled: true }, wrapper: harness.Wrapper });
  await waitFor(() => expect(view.result.current.timeline.timelineDisplayData?.pages).toHaveLength(1));
  await act(async () => { await view.result.current.timeline.fetchNextPage(); });
  const oldQueries = harness.model.client.getQueryCache().getAll().filter(query => query.queryKey.includes('timeline'));
  expect(oldQueries.some(query => query.state.data?.pages?.length === 2)).toBe(true);
  const staleFetchNextPage = view.result.current.timeline.fetchNextPage;
  view.rerender({ enabled: false });
  expect(view.result.current.timeline.timelineDisplayData).toBeUndefined();
  const reads = timelineReads.length;
  await act(async () => { await staleFetchNextPage(); });
  expect(timelineReads).toHaveLength(reads);
  expect(oldQueries.some(query => query.state.data?.pages?.length === 2)).toBe(true);
  view.rerender({ enabled: true, id: null });
  expect(view.result.current.timeline.timelineDisplayData).toBeUndefined();
});
it('re-admits both retained history pages after denial/restoration even when the actual startup timestamp and A cache key are unchanged', async () => {
  const displayedAdmissions = [];
  const view = renderHook(props => {
    const current = useTimeline(props);
    const pages = current.timeline.timelineDisplayData?.pages;
    if (pages) displayedAdmissions.push(pages.every(observationAdmitted));
    return current;
  }, { initialProps: { enabled: true }, wrapper: harness.Wrapper });
  await waitFor(() => expect(view.result.current.timeline.timelineDisplayData?.pages).toHaveLength(1));
  expect(view.result.current.startup.data.generated_at).toBe(fixedGeneratedAt);
  const originalSeed = view.result.current.startup.data.timeline;
  const originalAdmission = observationAdmissionIdentity(originalSeed);
  expect(originalAdmission).not.toBeNull();
  await act(async () => { await view.result.current.timeline.fetchNextPage(); });
  await waitFor(() => expect(view.result.current.timeline.timelineDisplayData?.pages).toHaveLength(2));
  const retainedQuery = harness.model.client.getQueryCache().getAll().find(query => query.queryKey.includes('timeline') && query.state.data?.pages?.length === 2);
  const retainedKey = retainedQuery.queryKey, oldData = retainedQuery.state.data;
  expect(oldData.pages.every(observationAdmitted)).toBe(true);
  const readsBeforeRestore = timelineReads.length;

  await act(async () => { await harness.updatePolicy({ access_allowed: false, read_only: true }); });
  view.rerender({ enabled: true });
  expect(view.result.current.timeline.timelineDisplayData).toBeUndefined();
  expect(harness.model.client.getQueryData(retainedKey)).toBe(oldData);
  expect(observationAdmissionIdentity(originalSeed)).toBeNull();
  expect(oldData.pages.some(observationAdmitted)).toBe(false);

  await act(async () => { await harness.updatePolicy({ access_allowed: true, read_only: false }); });
  view.rerender({ enabled: true });
  await waitFor(() => expect(view.result.current.startup.data?.generated_at).toBe(fixedGeneratedAt));
  expect(observationAdmissionIdentity(view.result.current.startup.data.timeline)).not.toBe(originalAdmission);
  await waitFor(() => expect(view.result.current.timeline.timelineDisplayData?.pages).toHaveLength(2));
  const restored = view.result.current.timeline.timelineDisplayData;
  expect(restored.pages.every(observationAdmitted)).toBe(true);
  expect(restored.pages[0]).not.toBe(oldData.pages[0]);
  expect(restored.pages[1]).not.toBe(oldData.pages[1]);
  expect(restored.pages[0].results[0].id).toBe(ids[3]);
  expect(restored.pages[1].results[0].id).toBe(ids[7]);
  expect(restored.pages[0].has_next).toBe(true);
  expect(restored.pages[0].next_cursor).toBe('synthetic-next-2');
  expect(view.result.current.timeline.hasNextPage).toBe(false);
  expect(timelineReads.slice(readsBeforeRestore)).toEqual([null, 'synthetic-next-2']);
  expect(harness.model.client.getQueryCache().find({ queryKey: retainedKey, exact: true })).toBe(retainedQuery);
  expect(harness.model.client.getQueryData(retainedKey)).toBe(restored);
  expect(displayedAdmissions).not.toContain(false);
});
