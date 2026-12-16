import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClockHarness } from '@/features/laboratory/ordered-definition/__tests__/clockHarness';
import { AuthContext } from '@/lib/auth/AuthContext';
import { invalidateServerClockReads } from '@/shared/lib/serverClock';
import { usePatientSearch } from '@/features/patients/hooks/usePatientQueries';
import { useTriageQueue } from '@/hooks/useVisitQueries';
import { useWardBoard } from '@/features/ward-board/hooks';
import { patientsApi } from '@/features/patients/api';
import { triageApi } from '@/features/triage/api';
import { wardBoardApi } from '@/features/ward-board/api';

let harness;
function Wrapper({ children }) {
  return (
    <harness.Wrapper>
      <AuthContext.Provider value={{ user: harness.model.user, facilityCode: 'QA28' }}>
        {children}
      </AuthContext.Provider>
    </harness.Wrapper>
  );
}

const lists = [
  ['directory', patientsApi, 'searchPatientsWithMeta', usePatientSearch, { query: 'synthetic-selection' }, { directory: true }],
  ['triage', triageApi, 'list', useTriageQueue, { view: 'active' }, {}],
  ['ward', wardBoardApi, 'getBoard', useWardBoard, { ward: 'ward-a' }, {}],
];

beforeEach(async () => { harness = await createClockHarness(); });
afterEach(() => { cleanup(); harness.dispose(); vi.restoreAllMocks(); });

async function loadFirstPage(list) {
  const [, api, method, useList, filters, options] = list;
  const first = { results: [{ id: 'first-row' }] };
  const next = Promise.withResolvers();
  const read = vi.spyOn(api, method).mockResolvedValueOnce(first).mockReturnValue(next.promise);
  const { result, rerender } = renderHook(({ page, changes, overrides }) =>
    useList({ ...filters, page, ...changes }, { ...options, ...overrides }), { wrapper: Wrapper, initialProps: { page: 1 } });
  await waitFor(() => expect(result.current.data).toBe(first));
  const change = (changes, overrides, page = 2) => rerender({ page, changes, overrides });
  return { result, change, first, next, read };
}

describe('clinical page transitions', () => {
  for (const list of lists) {
    it(`retains a read-only ${list[0]} page until its replacement arrives`, async () => {
      const { result, change, first, next, read } = await loadFirstPage(list);
      change();
      expect(result.current.isPlaceholderData).toBe(true);
      expect(result.current.isLoading).toBe(false);
      expect(result.current.data).toBe(first);
      expect(read).toHaveBeenCalledTimes(2);
      const queries = harness.model.client.getQueryCache().getAll();
      expect(queries.filter(query => query.state.data)).toHaveLength(1);
      expect(JSON.stringify(queries.map(query => query.queryKey))).not.toContain('synthetic-selection');
      const current = { results: [{ id: 'current-row' }] };
      next.resolve(current);
      await waitFor(() => expect(result.current.data).toBe(current));
      expect(result.current.isPlaceholderData).toBe(false);
    });
  }

  it.each([
    [0, { query: 'different-selection' }],
    [0, { ward: 'ward-b' }],
    [1, { view: 'completed' }],
    [2, { ward: 'ward-b' }],
    [2, { patient: 'different-selection' }],
  ])('never carries rows into another selection (%i, %j)', async (index, changes) => {
    const { result, change } = await loadFirstPage(lists[index]);
    change(changes);
    expect(result.current.data).toBeUndefined();
  });

  it('keeps the active queue during a priority change, clearing it immediately on denial', async () => {
    const { result, change } = await loadFirstPage(lists[1]);
    change({ priority: 'urgent' }, {}, 1);
    expect(result.current.isPlaceholderData).toBe(true);
    act(() => invalidateServerClockReads(true));
    expect(result.current.data).toBeUndefined();
  });

  it('drops a pending page when its owner is replaced, even under the same credentials', async () => {
    const { result, change } = await loadFirstPage(lists[0]);
    change();
    expect(result.current.isPlaceholderData).toBe(true);
    await act(async () => harness.replaceToken());
    expect(result.current.data).toBeUndefined();
  });

  it('keeps stable references across equal poll responses and still retains an eligible page', async () => {
    const { result, change, first, read } = await loadFirstPage(lists[1]);
    read.mockResolvedValueOnce(structuredClone(first));
    await act(async () => { await result.current.refetch(); });
    expect(result.current.data).toBe(first);
    change();
    expect(result.current.isPlaceholderData).toBe(true);
  });

  it('drops a placeholder when its network policy version changes', async () => {
    const { result, change } = await loadFirstPage(lists[2]);
    change();
    expect(result.current.isPlaceholderData).toBe(true);
    await act(async () => harness.updatePolicy({ policy_version: harness.model.decision.policy_version + 1 }));
    expect(result.current.data).toBeUndefined();
  });

  it('does not promote cached rows to eligible placeholder data on remount', async () => {
    const { first } = await loadFirstPage(lists[0]);
    cleanup();
    const { result, rerender } = renderHook(({ page }) => usePatientSearch(
      { ...lists[0][4], page }, { directory: true },
    ), { wrapper: Wrapper, initialProps: { page: 1 } });
    expect(result.current.data).toBe(first);
    rerender({ page: 2 });
    expect(result.current.data).toBeUndefined();
  });

  it('does not reuse an earlier success after an error', async () => {
    const { result, change, next } = await loadFirstPage(lists[0]);
    change();
    next.reject(new Error('denied'));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
    change({}, {}, 3);
    expect(result.current.data).toBeUndefined();
  });

  it('honors disabled and explicit no-placeholder consumers of the board', async () => {
    const { result, change } = await loadFirstPage(lists[2]);
    change({}, { placeholderData: undefined });
    expect(result.current.data).toBeUndefined();
    change({}, { enabled: false });
    expect(result.current.data).toBeUndefined();
  });
});
