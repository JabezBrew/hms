import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { useLabOrder, usePaginatedLabOrders } from '@/hooks/useLabQueries';
import { createClockHarness, json } from '../ordered-definition/__tests__/clockHarness';
import { ids, order, stamp } from '../ordered-definition/__tests__/fixtures';
import { observationAdmitted, observationAdmissionIdentity } from '../ordered-definition/readScope';
import { applyLabOrderStatus } from './applyLabOrderStatus';

let harness, wireOrder, rows, client;
beforeEach(async () => {
  wireOrder = { ...order(), status: 'ordered', specimens: [] };
  rows = [wireOrder, { ...wireOrder, id: ids[6] }];
  harness = await createClockHarness(url => new URL(url).pathname.endsWith('/orders')
    ? json(rows, { limit: 25, has_next: false }) : json(wireOrder));
  client = harness.model.client;
});
afterEach(() => { cleanup(); harness.dispose(); });

async function mountOrder(status) {
  const view = renderHook(() => ({
    detail: useLabOrder(ids[0]),
    list: usePaginatedLabOrders({ status }),
  }), { wrapper: harness.Wrapper });
  await waitFor(() => {
    expect(view.result.current.detail.data).toBeDefined();
    expect(view.result.current.list.data).toBeDefined();
  });
  const { detail, list } = view.result.current;
  const facilityId = harness.model.user.accessContext.facility_id;
  const selection = {
    detailKey: detail.observationQueryKey, worklistKey: list.observationQueryKey,
    order: detail.data, orderId: ids[0], facilityId,
  };
  const apply = (next, overrides) => applyLabOrderStatus(client, selection, {
    event_type: 'laboratory.order_status_summary_updated', entity_type: 'laboratory_order_summary',
    entity_id: facilityId, facility_id: facilityId, changed_fields: ['status'],
    version: 2, previous_version: 1, occurred_at: stamp, patch: { status: next }, ...overrides,
  });
  harness.fetchMock.mockClear();
  return { ...selection, view, detail, list, apply };
}

it('patches only the current list and rereads coalesced specimen collection and cancellation', async () => {
  const other = await mountOrder();
  const { apply, list, worklistKey, detail, detailKey } = await mountOrder();
  const [row, untouched] = list.data.results;
  expect(detail.data.specimens).toHaveLength(0);
  wireOrder = { ...order(), status: 'cancelled' };
  act(() => { expect(apply('cancelled')).toBe(true); });
  const patched = client.getQueryData(worklistKey);
  expect(patched.results[0]).toMatchObject({ status: 'cancelled', v2_status: 'cancelled' });
  expect(patched.results[1]).toBe(untouched);
  expect(observationAdmissionIdentity(patched.results[0])).toBe(observationAdmissionIdentity(row));
  expect(observationAdmitted(patched)).toBe(true);
  expect(client.getQueryState(worklistKey).dataUpdatedAt).toBe(list.dataUpdatedAt);
  expect(client.getQueryData(detailKey)).toBe(detail.data);
  await waitFor(() => expect(client.getQueryData(detailKey)).toMatchObject({
    status: 'cancelled', specimens: [{ id: ids[2] }],
  }));
  expect(observationAdmitted(client.getQueryData(detailKey))).toBe(true);
  expect(client.getQueryData(other.worklistKey)).toBe(other.list.data);
  expect(client.getQueryData(other.detailKey)).toBe(other.detail.data);
  expect(harness.fetchMock).toHaveBeenCalledTimes(1);
});

it('evicts only the matching order and adjusts both counts without refetching the worklist', async () => {
  const { apply, list, worklistKey, detailKey } = await mountOrder('ordered');
  wireOrder = { ...wireOrder, status: 'cancelled' };
  act(() => { expect(apply('cancelled')).toBe(true); });
  expect(client.getQueryData(worklistKey)).toMatchObject({ count: 1, total: 1, results: [list.data.results[1]] });
  await waitFor(() => expect(client.getQueryData(detailKey).status).toBe('cancelled'));
  expect(harness.fetchMock).toHaveBeenCalledTimes(1);
});

it('patches the display summary but rereads exact specimen facts through the authorized adapter', async () => {
  const { apply, detailKey, worklistKey } = await mountOrder();
  wireOrder = order();
  act(() => { expect(apply('specimen_collected')).toBe(true); });
  expect(client.getQueryData(worklistKey).results[0]).toMatchObject({ status: 'collected', v2_status: 'specimen_collected' });
  await waitFor(() => expect(client.getQueryData(detailKey).specimens).toHaveLength(1));
  expect(harness.fetchMock).toHaveBeenCalledTimes(1);
});

it('refuses unknown, incomplete, cross-facility and unbound changes before touching any cache', async () => {
  const { apply, list, worklistKey, detail, detailKey } = await mountOrder();
  expect(apply('unknown')).toBe(false);
  expect(apply('ordered')).toBe(false);
  expect(apply('cancelled', { facility_id: ids[6] })).toBe(false);
  expect(apply('cancelled', { changed_fields: [] })).toBe(false);
  expect(apply('cancelled', { patch: { status: 'cancelled', extra: 'untrusted' } })).toBe(false);
  expect(client.getQueryData(worklistKey)).toBe(list.data);
  expect(client.getQueryData(detailKey)).toBe(detail.data);
});

it('falls back when the selected order is missing from the current page', async () => {
  rows = [];
  const { apply } = await mountOrder('cancelled');
  expect(apply('cancelled')).toBe(false);
});

it('declines an in-flight worklist read and rejects retained callbacks after network revocation', async () => {
  const { apply, view, list, worklistKey } = await mountOrder();
  let release;
  harness.fetchMock.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  let pending;
  act(() => { pending = list.refetch(); });
  await waitFor(() => expect(release).toBeTypeOf('function'));
  expect(apply('cancelled')).toBe(false);
  await act(async () => { release(json(rows)); await pending; });
  await act(async () => { await harness.updatePolicy({ access_allowed: false, read_only: true }); });
  view.rerender();
  expect(observationAdmitted(client.getQueryData(worklistKey))).toBe(false);
  expect(apply('cancelled')).toBe(false);
});
