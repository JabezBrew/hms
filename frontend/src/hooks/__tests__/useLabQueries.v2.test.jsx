import { QueryClient } from '@tanstack/react-query';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  labKeys,
  patchLabOrderStatusSummary,
  useCreateLabSpecimen,
  useLabOrder,
  useLabPanel,
  useLabResult,
  useLabSpecimen,
  useLabTest,
  useStartProcessingLabOrder,
} from '../useLabQueries';
import { laboratoryApi } from '@/features/laboratory/api';
import { createClockHarness } from '@/features/laboratory/ordered-definition/__tests__/clockHarness';

vi.mock('@/features/laboratory/api', () => ({
  laboratoryApi: {
    createLabSpecimen: vi.fn(),
    startProcessingLabOrder: vi.fn(),
    getLabTest: vi.fn(),
    getLabPanel: vi.fn(),
    getLabOrder: vi.fn(),
    getLabSpecimen: vi.fn(),
    getLabResult: vi.fn(),
  },
}));

let harness;
const createWrapper = () => harness.Wrapper;
afterEach(() => { cleanup(); harness?.dispose(); });

async function expectSuccessfulHook(render) {
  const { result } = renderHook(render, { wrapper: createWrapper() });
  await waitFor(() => {
    expect(result.current.isSuccess).toBe(true);
  });
}

describe('useLabQueries Rust V2 behavior', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    Object.values(laboratoryApi).forEach((mockFn) => {
      mockFn.mockResolvedValue({});
    });
    harness = await createClockHarness();
  });

  it('threads React Query AbortSignal into lab detail reads', async () => {
    await expectSuccessfulHook(() => useLabTest('test-1'));
    await expectSuccessfulHook(() => useLabPanel('panel-1'));
    await expectSuccessfulHook(() => useLabOrder('order-1'));
    await expectSuccessfulHook(() => useLabSpecimen('specimen-1'));
    await expectSuccessfulHook(() => useLabResult('result-1'));

    expect(laboratoryApi.getLabTest).toHaveBeenCalledWith('test-1', {
      signal: expect.any(AbortSignal),
    });
    expect(laboratoryApi.getLabPanel).toHaveBeenCalledWith('panel-1', {
      signal: expect.any(AbortSignal),
    });
    expect(laboratoryApi.getLabOrder).toHaveBeenCalledWith('order-1', {
      signal: expect.any(AbortSignal),
    });
    expect(laboratoryApi.getLabSpecimen).toHaveBeenCalledWith('specimen-1', {
      signal: expect.any(AbortSignal),
    });
    expect(laboratoryApi.getLabResult).toHaveBeenCalledWith('result-1', {
      signal: expect.any(AbortSignal),
    });
  });

  it('keeps detail context out of query keys and conceals it immediately when changing orders', async () => {
    const order = {
      id: 'order-1', patient_code: 'private-marker-mrn', clinical_notes: 'private-marker-indication',
      patient_context: { patient_name: 'private-marker-name', prior_results: [{ value: 'private-marker-value' }] },
    };
    laboratoryApi.getLabOrder.mockResolvedValueOnce(order).mockResolvedValueOnce({ id: 'order-2' });
    const { result, rerender } = renderHook(id => useLabOrder(id), {
      initialProps: order.id, wrapper: createWrapper(),
    });
    await waitFor(() => expect(result.current.data).toEqual(order));
    expect(result.current.observationQueryKey.at(-1)).toMatchObject({
      request_scope: expect.any(String), admission_scope: expect.any(String),
    });
    rerender('order-2');
    expect(result.current.data).toBeUndefined();
    await waitFor(() => expect(result.current.data?.id).toBe('order-2'));
    const keys = harness.model.client.getQueryCache().getAll().map(query => query.queryKey);
    expect(JSON.stringify(keys)).not.toContain('private-marker');
  });

  it.each([
    ['collection', useCreateLabSpecimen, { order: 'order-1', specimen_type: 'blood' }, 'ordered', 'collected'],
    ['start processing', useStartProcessingLabOrder, 'order-1', 'collected', 'processing'],
  ])('invalidates both native worklist buckets after %s', async (_action, useCommand, input, from, to) => {
    const source = labKeys.ordersList({ status: from });
    const target = labKeys.ordersList({ status: to });
    const exact = labKeys.order('order-1');
    const { client } = harness.model;
    client.setQueryData(source, { results: [{ id: 'order-1' }] });
    client.setQueryData(target, { results: [] });
    client.setQueryData(exact, { id: 'order-1' });
    laboratoryApi.createLabSpecimen.mockResolvedValue({ id: 'specimen-1', order: 'order-1' });
    laboratoryApi.startProcessingLabOrder.mockResolvedValue({ id: 'order-1', status: 'processing' });

    const { result } = renderHook(useCommand, { wrapper: createWrapper() });
    await act(async () => {
      await result.current.mutateAsync(input);
    });

    for (const key of [source, target, exact]) {
      expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    }
  });

  it('patches lab order status summaries without broad list invalidation', () => {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
        mutations: { retry: false },
      },
    });
    const orderedKey = labKeys.ordersPaginatedList({ status: 'ordered' });
    const completedKey = labKeys.ordersPaginatedList({ status: 'completed' });
    queryClient.setQueryData(labKeys.order('order-1'), {
      id: 'order-1',
      status: 'ordered',
      status_display: 'Ordered',
    });
    queryClient.setQueryData(orderedKey, {
      count: 1,
      results: [{ id: 'order-1', status: 'ordered', status_display: 'Ordered' }],
    });
    queryClient.setQueryData(completedKey, {
      count: 0,
      results: [],
    });

    const patched = patchLabOrderStatusSummary(queryClient, {
      id: 'order-1',
      status: 'completed',
      status_display: 'Completed',
      patient_mrn: 'P-10001',
    });

    expect(patched).toBe(true);
    expect(queryClient.getQueryData(labKeys.order('order-1'))).toMatchObject({
      id: 'order-1',
      status: 'completed',
      status_display: 'Completed',
    });
    expect(queryClient.getQueryData(orderedKey)).toMatchObject({
      count: 0,
      results: [],
    });
    expect(JSON.stringify(queryClient.getQueryData(labKeys.order('order-1')))).not.toContain('P-10001');
  });
});
