import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  patchWardBoardQueueStatus,
  patchWardBoardTaskDelta,
  useWardBoard,
  useWardBoardLiveUpdates,
  wardBoardKeys,
} from './index';
import { wardBoardApi } from '@/features/ward-board/api';
import { useRustRealtime } from '@/hooks/websocket/useRustRealtime';
import { WardBoardWebSocket } from '@/lib/websocket';

const websocketMocks = vi.hoisted(() => ({
  connect: vi.fn(),
  disconnect: vi.fn(),
  on: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    isAuthenticated: true,
    user: { user_type: 'nurse' },
    facilityCode: 'HMS',
    getAccessToken: () => 'access-token-123',
    refreshAccessToken: vi.fn(),
  }),
}));

vi.mock('@/lib/websocket', () => ({
  WardBoardWebSocket: vi.fn(function WardBoardWebSocketMock() {
    return {
    on: websocketMocks.on,
    connect: websocketMocks.connect,
    disconnect: websocketMocks.disconnect,
    };
  }),
}));

vi.mock('@/hooks/websocket/useRustRealtime', () => ({ useRustRealtime: vi.fn(() => false) }));

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function createWrapper(queryClient = createQueryClient()) {
  return function Wrapper({ children }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

describe('useWardBoardLiveUpdates in Rust V2 mode', () => {
  const originalRuntimeConfig = globalThis.window.__HMS_RUNTIME_CONFIG__;

  beforeEach(() => {
    globalThis.window.__HMS_RUNTIME_CONFIG__ = {
      apiMode: 'rust-v2',
      v2ApiBaseUrl: 'http://localhost:8080/api/v2',
    };
    vi.clearAllMocks();
  });

  afterEach(() => {
    globalThis.window.__HMS_RUNTIME_CONFIG__ = originalRuntimeConfig;
    vi.restoreAllMocks();
  });

  it('does not open the legacy ward-board websocket', () => {
    const { result } = renderHook(() => useWardBoardLiveUpdates({ filters: { scope: 'all' } }), {
      wrapper: createWrapper(),
    });

    expect(result.current).toEqual({
      isConnected: false,
      connectionError: null,
    });
    expect(useRustRealtime).toHaveBeenLastCalledWith('ward_board', false, expect.any(Function), undefined, expect.any(Function));
    expect(WardBoardWebSocket).not.toHaveBeenCalled();
    expect(websocketMocks.connect).not.toHaveBeenCalled();
  });

  it('refetches only the active, authorized board query when its exact ward sends a hint', async () => {
    const queryClient = createQueryClient();
    const wardId = '10101010-0000-4000-8000-000000000101';
    const filters = { ward: wardId, patient: 'synthetic-patient-selection', page: 1 };
    const read = vi.spyOn(wardBoardApi, 'getBoard').mockResolvedValue({ count: 1, results: [] });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const { result } = renderHook(() => {
      const board = useWardBoard(filters);
      const live = useWardBoardLiveUpdates({ filters, enabled: board.isSuccess });
      return { board, live };
    }, { wrapper: createWrapper(queryClient) });

    await waitFor(() => expect(result.current.board.isSuccess).toBe(true));
    expect(useRustRealtime).toHaveBeenLastCalledWith('ward_board', true, expect.any(Function), wardId, expect.any(Function));
    const [query] = queryClient.getQueryCache().getAll();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(query.state.dataUpdatedAt);
    expect(query.options.refetchInterval(query)).toBe(30_000);
    clock.mockRestore();
    expect(JSON.stringify(query.queryKey)).not.toContain(filters.patient);
    act(() => useRustRealtime.mock.lastCall[2]());
    expect(invalidate).toHaveBeenCalledExactlyOnceWith({ queryKey: query.queryKey, exact: true, type: 'active' });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(read.mock.lastCall[0]).toEqual(filters);
  });

  it('does not keep the previous patient selection visible while a new selection loads', async () => {
    const wardId = '10101010-0000-4000-8000-000000000101';
    const read = vi.spyOn(wardBoardApi, 'getBoard');
    read.mockResolvedValueOnce({ count: 1, results: [{ id: 'synthetic-first-record' }] });
    read.mockImplementation(() => new Promise(() => {}));
    const { result, rerender } = renderHook(({ patient }) => useWardBoard({ ward: wardId, patient }), {
      initialProps: { patient: 'synthetic-first-selection' }, wrapper: createWrapper(),
    });
    await waitFor(() => expect(result.current.data?.results).toEqual([{ id: 'synthetic-first-record' }]));
    rerender({ patient: 'synthetic-second-selection' });
    expect(result.current.data).toBeUndefined();
  });
});

describe('ward-board realtime cache patches', () => {
  it('keeps legacy event patches out of authorization-scoped Rust queries', () => {
    const client = createQueryClient();
    const key = wardBoardKeys.board({ ward_id: 'ward-1' }, 'authorized-selection');
    const page = { results: [{ tasks: [{ id: 'task-1', status: 'open' }] }] };
    client.setQueryData(key, page);
    expect(patchWardBoardTaskDelta(client, {
      event_type: 'ward_board.task_state_changed', entity_id: 'task-1', patch: { status: 'completed' },
    })).toBe(false);
    expect(patchWardBoardQueueStatus(client, {
      event_type: 'ward_board.queue_status_updated', patch: { open_tasks: 3 },
    })).toBe(false);
    expect(client.getQueryData(key)).toBe(page);
  });

  it('patches task state without refetching the full board', () => {
    const queryClient = createQueryClient();
    const key = wardBoardKeys.board({ ward_id: 'ward-1' });
    queryClient.setQueryData(key, {
      count: 1,
      results: [
        {
          patient_id: 'local-patient-1',
          open_task_count: 1,
          tasks: [{ id: 'task-1', status: 'pending', title: 'Review vitals' }],
        },
      ],
    });

    const patched = patchWardBoardTaskDelta(queryClient, {
      event_type: 'ward_board.task_state_changed',
      entity_type: 'ward_board_task',
      entity_id: 'task-1',
      version: 2,
      changed_fields: ['status'],
      occurred_at: '2026-05-22T12:00:00Z',
      patch: { status: 'completed' },
    });

    expect(patched).toBe(true);
    expect(queryClient.getQueryData(key).results[0]).toMatchObject({
      open_task_count: 0,
      tasks: [
        expect.objectContaining({
          id: 'task-1',
          status: 'completed',
          state: 'completed',
        }),
      ],
    });
  });

  it('patches queue freshness from PHI-free realtime metadata', () => {
    const queryClient = createQueryClient();
    const key = wardBoardKeys.board({ ward_id: 'ward-1' });
    queryClient.setQueryData(key, {
      count: 2,
      results: [],
      summary: { open_tasks: 4, last_updated: '2026-05-22T11:00:00Z' },
    });

    const patched = patchWardBoardQueueStatus(queryClient, {
      event_type: 'ward_board.queue_status_updated',
      entity_type: 'ward_board_projection',
      entity_id: 'facility-projection',
      version: 3,
      changed_fields: ['open_task_count', 'queue_status'],
      occurred_at: '2026-05-22T12:05:00Z',
      patch: { open_tasks: 3, patient_mrn: 'P-10001' },
    });

    const data = queryClient.getQueryData(key);
    expect(patched).toBe(true);
    expect(data.summary).toMatchObject({
      open_tasks: 3,
      last_updated: '2026-05-22T12:05:00Z',
    });
    expect(JSON.stringify(data)).not.toContain('P-10001');
  });
});
