// HTTP-boundary tests only: this double does not prove persistence or native auth.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { laboratoryApi } from '@/lib/api/laboratory';
import { v2Api, v2ApiWithResponseValidation } from '@/lib/api/v2/client';
import { networkClockCurrent } from '@/lib/api/v2/networkAccessGuard';
import { clockToken } from '@/features/auth/__tests__/clock-fixtures';
import { createClockHarness, json } from './clockHarness';
import { getWriteUncertaintySnapshot, WRITE_UNCERTAINTY_KEY } from '@/lib/api/v2/writeUncertainty';
import { laboratoryResponseValidators } from '../model';
import { ids, captured, order, result } from './fixtures';

let harness;
beforeEach(async () => {
  harness = await createClockHarness();
  harness.fetchMock.mockClear();
});
afterEach(() => { harness.dispose(); });

it('retains an unkeyed intent after malformed HTTP200, rejects a second POST, and never lets GET confirm it', async () => {
  const malformed = order(); delete malformed.order_tests[0].test.ordered_definition;
  fetch.mockResolvedValueOnce(json(malformed));
  const body = { patient_id: ids[1], test_ids: [ids[4]], panel_ids: [], priority: 'routine' };
  expect(networkClockCurrent(harness.model.decision)).toBe(true);
  await expect(laboratoryApi.createLabOrder(body)).rejects.toMatchObject({ data: { error: { code: 'write_response_unconfirmed' } } });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][1].method).toBe('POST');
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(1);
  const first = fetch.mock.calls[0][1].body;
  await expect(laboratoryApi.createLabOrder(body)).rejects.toBeDefined();
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockResolvedValueOnce(json(order())); await laboratoryApi.getLabOrder(ids[0]);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(1);
  expect(fetch.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
  expect(first).not.toContain('ordered_definition');
  const persisted = sessionStorage.getItem(WRITE_UNCERTAINTY_KEY);
  expect(persisted).not.toContain(captured().name);
  expect(persisted).not.toContain(harness.bearer());
});
it('rejects a malformed current result instead of returning an old or unknown observation', async () => {
  fetch.mockResolvedValueOnce(json(result())); expect((await laboratoryApi.getLabResult(ids[3])).ordered_definition).toEqual(captured());
  const bad = result(); delete bad.ordered_definition;
  fetch.mockResolvedValueOnce(json(bad));
  await expect(laboratoryApi.getLabResult(ids[3])).rejects.toMatchObject({ data: { error: { code: 'laboratory_observation_unavailable' } } });
});
it('reuses the real validated generated client but reads current configured credentials on each request', async () => {
  const client = v2ApiWithResponseValidation(laboratoryResponseValidators.result);
  expect(v2ApiWithResponseValidation(laboratoryResponseValidators.result)).toBe(client);
  fetch.mockResolvedValueOnce(json(result())); await client.getLaboratoryResultById({ id: ids[3] });
  await harness.replaceToken(clockToken({ ordinary: true, session: ids[7] }));
  fetch.mockResolvedValueOnce(json(result())); await client.getLaboratoryResultById({ id: ids[3] });
  expect(fetch.mock.calls.at(-1)[1].headers.Authorization).toBe(`Bearer ${harness.bearer()}`);
});
it('leaves a non-opt-in operation and explicit Django mode on their original shapes', async () => {
  fetch.mockResolvedValueOnce(json({ id: ids[3] }));
  expect((await v2Api.getLaboratoryResultById({ id: ids[3] })).data).toEqual({ id: ids[3] });
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'legacy' };
  fetch.mockResolvedValueOnce(json({ id: ids[0], order_tests: [] }));
  const legacy = await laboratoryApi.getLabOrder(ids[0]);
  expect(legacy).not.toHaveProperty('ordered_definition');
});
it('preserves cancellation as AbortError through the opted-in generated operation', async () => {
  const aborted = new DOMException('Aborted', 'AbortError'); fetch.mockRejectedValueOnce(aborted);
  await expect(laboratoryApi.getLabResult(ids[3])).rejects.toBe(aborted);
});
