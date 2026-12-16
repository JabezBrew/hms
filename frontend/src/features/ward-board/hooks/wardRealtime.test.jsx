import { createHash, webcrypto } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useRustRealtime } from '@/hooks/websocket/useRustRealtime';
import { wardBoardApi } from '../api';
import { getBoardSummary } from '../components/wardBoardUtils';
import { useWardBoard, useWardBoardLiveUpdates, useWardBoardPatient, wardBoardKeys } from './index';

vi.mock('@/lib/auth', () => ({ useAuth: () => ({
  isAuthenticated: true, user: { id: 'operator', accessContext: { facility_id: facility } },
}) }));
vi.mock('@/hooks/websocket/useRustRealtime', () => ({ useRustRealtime: vi.fn(() => true) }));

const facility = 'e0000000-0000-4000-8000-000000000001';
const ward = 'e0000000-0000-4000-8000-000000000002';
const admission = 'e0000000-0000-4000-8000-000000000003';
const patient = 'synthetic-selection';
const taskId = 'e0000000-0000-4000-8000-000000000004';
const nextDue = '2026-12-16T12:00:00Z';
const at = '2026-12-16T12:01:00Z';
const filters = { ward, view: 'by-patient', page: 1 };
const row = {
  ward_id: ward, patient_id: patient, admission_id: admission, placement_revision: 3,
  open_nursing_task_count: 1, open_task_count: 1, open_tasks_count: 1,
  overdue_nursing_task_count: 1, overdue_task_count: 1, overdue_tasks: 1,
  next_nursing_task_due_at: nextDue, tasks: [], last_activity_at: nextDue,
};
const page = { count: 2, results: [
  row, { ...row, patient_id: 'other', admission_id: 'e0000000-0000-4000-8000-000000000005' },
] };
const task = {
  id: taskId, patient_id: patient, admission_case_id: admission, service_ward_id: ward,
  route_version: 1, status: 'open', urgency: 'pending', completed_at: null, cancelled_at: null,
};
const details = { patient_id: patient, tasks_complete: true, task_scope: 'authorized_service_wards', tasks: [task] };

function event(status) {
  const queue = ['open_tasks', 'overdue', 'next_nursing_task_due_at', 'last_updated'];
  return {
    event_type: status ? 'ward_board.task_state_changed' : 'ward_board.queue_status_updated',
    entity_type: status ? 'ward_board_task' : 'ward_board_projection',
    entity_id: facility, facility_id: facility, previous_version: 1, version: 2,
    occurred_at: at, changed_fields: status ? ['status', ...queue] : queue,
    patch: {
      admission_key: createHash('sha256').update(admission).digest('hex'), placement_revision: 3,
      open_tasks: 0, overdue: 0, next_nursing_task_due_at: null, last_updated: at,
      ...(status && { task_id: taskId, status }),
    },
  };
}

let client, loadBoard, loadDetail;
beforeEach(() => {
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2', v2ApiBaseUrl: 'https://api.test.invalid/api/v2' });
  vi.stubGlobal('crypto', webcrypto);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  loadBoard = vi.spyOn(wardBoardApi, 'getBoard').mockResolvedValue(page);
  loadDetail = vi.spyOn(wardBoardApi, 'getPatient').mockResolvedValue(details);
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

async function mount({ drawer = true, selection = filters } = {}) {
  const { result } = renderHook(() => {
    const board = useWardBoard(selection);
    const panel = useWardBoardPatient(patient, { admissionId: admission, enabled: drawer });
    useWardBoardLiveUpdates({ filters: selection, enabled: board.isSuccess });
    return { board, panel, data: board.data, tasks: panel.data?.tasks };
  }, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  await waitFor(() => expect(result.current.board.isSuccess && (!drawer || result.current.panel.isSuccess)).toBe(true));
  const [, , invalidate, , patch] = useRustRealtime.mock.lastCall;
  return { result, invalidate, patch };
}

it.each(['completed', 'cancelled'])('patches a confirmed %s task and the active row without renewing HTTP freshness', async (status) => {
  const { patch, result } = await mount();
  const query = client.getQueryCache().find({ queryKey: wardBoardKeys.lists(), exact: false, type: 'active' });
  const otherScope = wardBoardKeys.board(filters, 'another-scope');
  const otherFilters = wardBoardKeys.board({ ...filters, page: 2 }, query.queryKey.at(-1).scope);
  const original = result.current.board.data;
  const originalRead = result.current.board.dataUpdatedAt;
  vi.spyOn(Date, 'now').mockReturnValue(originalRead + 12_000);
  client.setQueryData(otherScope, original);
  client.setQueryData(otherFilters, original);
  act(() => expect(patch(event(status))).toBe(true));
  await waitFor(() => expect(result.current.panel.data.tasks[0].status).toBe(status));
  expect(result.current.panel.data.tasks[0]).toEqual({ ...task, status, urgency: status });
  const board = result.current.board.data;
  expect(board.results[0]).toMatchObject({
    open_nursing_task_count: 0, open_task_count: 0, open_tasks_count: 0,
    overdue_nursing_task_count: 0, overdue_task_count: 0, overdue_tasks: 0,
    next_nursing_task_due_at: null, last_activity_at: nextDue,
  });
  expect(board.results[1]).toBe(original.results[1]);
  expect(getBoardSummary(board, board.results)).toMatchObject({
    openTasks: 1, overdueTasks: 1, lastUpdated: new Date(originalRead).toISOString(),
  });
  expect(board.queue_last_updated).toBe(at);
  expect(result.current.board.dataUpdatedAt).toBe(originalRead);
  expect(query.options.refetchInterval(query)).toBe(18_000);
  expect(client.getQueryData(otherScope)).toBe(original);
  expect(client.getQueryData(otherFilters)).toBe(original);
  expect(loadBoard).toHaveBeenCalledOnce();
  expect(loadDetail).toHaveBeenCalledOnce();
});

it('updates only queue counters without loading clinical task details', async () => {
  const { patch, result } = await mount({ drawer: false });
  const delta = event();
  Object.assign(delta.patch, { open_tasks: 2, overdue: 2, next_nursing_task_due_at: nextDue });
  act(() => expect(patch(delta)).toBe(true));
  await waitFor(() => expect(result.current.board.data.queue_last_updated).toBe(at));
  const board = result.current.board.data;
  expect(getBoardSummary(board, board.results)).toMatchObject({ openTasks: 3, overdueTasks: 3 });
  expect(board.results[0].tasks).toEqual([]);
  expect(loadBoard).toHaveBeenCalledOnce();
  expect(loadDetail).not.toHaveBeenCalled();
});

it.each(['exact', 'fallback'])('discards a closed drawer before reopening after a %s update', async mode => {
  const { result } = renderHook(() => {
    const board = useWardBoard(filters);
    useWardBoardLiveUpdates({ filters });
    return board.isSuccess;
  }, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  await waitFor(() => expect(result.current).toBe(true));
  const open = () => renderHook(() => useWardBoardPatient(patient, { admissionId: admission }), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  const panel = open();
  await waitFor(() => expect(panel.result.current.data?.tasks[0].status).toBe('open'));
  const drawer = client.getQueryCache().find({ queryKey: wardBoardKeys.patients(), exact: false });
  panel.unmount();
  const [, , invalidate, , patch] = useRustRealtime.mock.lastCall;
  act(() => {
    if (mode === 'exact') expect(patch(event('completed'))).toBe(true);
    else invalidate();
  });
  expect(client.getQueryState(drawer.queryKey)).toBeUndefined();
  expect(loadDetail).toHaveBeenCalledOnce();
  loadDetail.mockResolvedValue({ ...details, tasks: [{ ...task, status: 'completed' }] });
  const reopened = open();
  expect(reopened.result.current.data).toBeUndefined();
  await waitFor(() => expect(reopened.result.current.data?.tasks[0].status).toBe('completed'));
});

it('recovers an out-of-window task change when an ordinary HTTP read finds changed counters', async () => {
  const { result } = await mount();
  await act(async () => { await result.current.board.refetch(); });
  expect(loadDetail).toHaveBeenCalledOnce();
  loadBoard.mockResolvedValue({ ...page, results: [{ ...row, open_nursing_task_count: 0 }] });
  loadDetail.mockResolvedValue({ ...details, tasks: [{ ...task, status: 'completed' }] });
  await act(async () => { await result.current.board.refetch(); });
  await waitFor(() => expect(result.current.panel.data.tasks[0].status).toBe('completed'));
  expect(loadDetail).toHaveBeenCalledTimes(2);
});

it('rejects delayed transitions that conflict with a newer HTTP page', async () => {
  const { patch } = await mount({ drawer: false });
  const queue = event();
  expect(patch(queue)).toBe(false);
  Object.assign(queue.patch, { open_tasks: 3, overdue: 2, next_nursing_task_due_at: nextDue });
  expect(patch(queue)).toBe(false);
  const taskChange = event('completed');
  Object.assign(taskChange.patch, { open_tasks: 2, overdue: 1, next_nursing_task_due_at: nextDue });
  expect(patch(taskChange)).toBe(false);
});

it('cancels an initial read that predates an invalidation', async () => {
  loadBoard.mockImplementationOnce(() => new Promise(() => {}));
  const { result } = renderHook(() => {
    const board = useWardBoard(filters);
    useWardBoardLiveUpdates({ filters });
    return board.isSuccess;
  }, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  const { signal } = loadBoard.mock.lastCall[1];
  act(() => useRustRealtime.mock.lastCall[2]());
  expect(signal.aborted).toBe(true);
  await waitFor(() => expect(result.current).toBe(true));
  expect(loadBoard).toHaveBeenCalledTimes(2);
});

it('refuses incomplete, foreign, malformed or unmatched patches without partially updating the board or drawer', async () => {
  const { patch, result, invalidate } = await mount();
  const delta = event('completed');
  const before = result.current.board.data;
  expect(patch(event())).toBe(false);
  expect(patch({ ...delta, facility_id: ward })).toBe(false);
  for (const fields of [
    { placement_revision: 2 }, { admission_key: 'f'.repeat(64) }, { task_id: ward },
    { open_tasks: -1 }, { overdue: 3 }, { open_tasks: 1 }, { next_nursing_task_due_at: undefined },
    { status: 'unknown' }, { note: 'unexpected' }, { last_updated: 'invalid' },
  ]) {
    expect(patch({ ...delta, patch: { ...delta.patch, ...fields } })).toBe(false);
  }
  expect(result.current.board.data).toBe(before);
  expect(result.current.panel.data.tasks[0].status).toBe('open');
  act(() => invalidate());
  await waitFor(() => expect(loadDetail).toHaveBeenCalledTimes(2));
  expect(loadBoard).toHaveBeenCalledTimes(2);
});

it('falls back if ordering depends on task counts', async () => {
  const { patch, result } = await mount({ selection: { ...filters, view: 'by-urgency' } });
  expect(patch(event('completed'))).toBe(false);
  expect(result.current.board.data.results[0].open_task_count).toBe(1);
});

it('does not carry a decision across service wards', async () => {
  loadDetail.mockResolvedValue({ ...details, tasks: [{ ...task, service_ward_id: facility }] });
  const { patch } = await mount();
  expect(patch(event('completed'))).toBe(false);
});

it('forces a fresh read if an older HTTP request could overwrite the delta', async () => {
  const { patch, result, invalidate } = await mount();
  loadBoard.mockImplementationOnce(() => new Promise(() => {}));
  act(() => { void result.current.board.refetch(); });
  const { signal } = loadBoard.mock.lastCall[1];
  expect(patch(event('completed'))).toBe(false);
  act(() => invalidate());
  await waitFor(() => expect(loadBoard).toHaveBeenCalledTimes(3));
  expect(signal.aborted).toBe(true);
});

it('continues with ordinary reads when the browser has no digest API', async () => {
  vi.stubGlobal('crypto', {});
  const { patch, result } = await mount();
  expect(result.current.board.data).toEqual(page);
  expect(patch(event('cancelled'))).toBe(false);
});
