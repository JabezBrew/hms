import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bindModeledNetworkGuard } from '@/tests/networkClockModel';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Request } from '../client';
import {
  acknowledgeWriteReview,
  activateWriteUncertainty,
  assertExactWriteRecoveryReviewCurrent,
  getWriteUncertaintySnapshot,
  resetWriteUncertaintyForTests,
  wardPrimaryTeamAllocationRecoveryCandidate,
  WRITE_UNCERTAINTY_KEY,
} from '../writeUncertainty';

const [actor, facility, ward, unit, requestId, otherWard, otherActor, otherRequest] = Array.from(
  { length: 8 }, (_, index) => `7215abc0-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
);
const principal = { id: actor, facility_id: facility, active_profile: 'hospital' };
const path = '/api/v2/wards/{ward_id}/primary-team-allocations';
const authority = 'synthetic-primary-team-allocation-authority';
const runtime = window.__HMS_RUNTIME_CONFIG__;
const submitted = {
  client_request_id: requestId, unit_id: unit, expected_unit_version: 3, expected_allocation_version: null, enabled: true,
};
const receipt = {
  ward_id: ward, team: { unit_id: unit, unit_name: 'Synthetic team' }, reviewed_input: submitted, previous: null,
  allocation: { enabled: true, version: 1, configured_by_user_id: actor, configured_at: '2026-12-10T08:15:00Z' },
  recorded_at: '2026-12-10T08:15:00Z', recorded_by_user_id: actor,
};
const entries = () => getWriteUncertaintySnapshot().entries;
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json' },
});
const submit = (body = submitted, wardId = ward) => v2Request({ method: 'POST', path, pathParams: { ward_id: wardId }, body });
const read = (original = requestId, wardId = ward) => v2Request({
  path: `${path}/requests/{request_id}`, pathParams: { ward_id: wardId, request_id: original },
});

function activate() {
  activateWriteUncertainty(principal, { authority, transport: getV2ClientScopeKey() });
}

beforeEach(() => {
  __resetV2ApiClientForTests();
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn());
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
  configureV2ApiClient({ getAccessToken: () => 'SYNTHETIC-PRIMARY-TEAM-ALLOCATION', getFacilityCode: () => 'QA', canRefreshSession: () => false });
  bindModeledNetworkGuard({
    transportScope: getV2ClientScopeKey(), authorityScope: authority, principal,
  }).update({ confirmed: true, decision: { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 } });
  activate();
});

afterEach(() => {
  __resetV2ApiClientForTests();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

async function loseResponse(input) {
  fetch.mockRejectedValueOnce(new TypeError('Synthetic response loss'));
  await expect(submit(input)).rejects.toMatchObject({ status: 0 });
  await vi.waitFor(() => expect(entries()).toHaveLength(1));
}

it('limits explicit POST retry to the exact ward, UUID and wire input', async () => {
  await loseResponse();
  const blocked = { data: { error: { code: 'write_review_required' } } };
  await expect(submit(submitted, otherWard)).rejects.toMatchObject(blocked);
  await expect(submit({ ...submitted, expected_unit_version: 4 })).rejects.toMatchObject(blocked);
  await expect(submit({ ...submitted, client_request_id: otherRequest })).rejects.toMatchObject(blocked);
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockResolvedValueOnce(json({ data: receipt }));
  await expect(submit()).resolves.toEqual({ data: receipt });
  expect(entries()).toHaveLength(0);
});

it('allows only the exact original actor, ward, request and input to review a retained write after reload', async () => {
  await loseResponse();
  const stored = sessionStorage.getItem(WRITE_UNCERTAINTY_KEY);
  expect(stored).toContain(requestId);
  for (const privateValue of [ward, unit, actor, 'expected_unit_version']) expect(stored).not.toContain(privateValue);
  resetWriteUncertaintyForTests({ preserveStorage: true });
  activate();
  await vi.waitFor(() => expect(entries()).toHaveLength(1));
  expect(await wardPrimaryTeamAllocationRecoveryCandidate(otherWard)).toBeNull();
  const candidate = await wardPrimaryTeamAllocationRecoveryCandidate(ward);
  expect(candidate).toEqual({ requestId, entryId: entries()[0].id });

  fetch.mockResolvedValueOnce(json({ data: [{ ...receipt, unit_version: 3 }] }));
  await v2Request({ path, pathParams: { ward_id: ward } });
  expect(entries()[0].reviewed).toBe(false);

  for (const [value, requested, requestedWard] of [
    [{ ...receipt, recorded_by_user_id: otherActor }, requestId, ward],
    [{ ...receipt, ward_id: otherWard }, requestId, ward],
    [receipt, otherRequest, ward],
    [receipt, requestId, otherWard],
    [{ ...receipt, reviewed_input: { ...submitted, expected_unit_version: 4 } }, requestId, ward],
    [{ ...receipt, allocation: { ...receipt.allocation, version: 2 } }, requestId, ward],
  ]) {
    fetch.mockResolvedValueOnce(json({ data: value }));
    await read(requested, requestedWard);
    expect(entries()[0].reviewed).toBe(false);
  }

  await expect(acknowledgeWriteReview(candidate.entryId, principal)).rejects.toMatchObject({ status: 409 });
  fetch.mockResolvedValueOnce(json({ data: receipt }));
  const result = await read();
  expect(() => assertExactWriteRecoveryReviewCurrent({ ...result }, candidate.entryId)).toThrow();
  expect(() => assertExactWriteRecoveryReviewCurrent(result, candidate.entryId)).not.toThrow();
  expect(entries()).toMatchObject([{ reviewed: true }]);
  await acknowledgeWriteReview(candidate.entryId, principal);
  expect(entries()).toHaveLength(0);
});

it('matches the Rust normalization of UUID casing and a missing allocation version in the original POST', async () => {
  await loseResponse({ ...submitted, client_request_id: requestId.toUpperCase(), unit_id: unit.toUpperCase(), expected_allocation_version: undefined });
  const candidate = await wardPrimaryTeamAllocationRecoveryCandidate(ward);
  expect(candidate.requestId).toBe(requestId.toUpperCase());
  fetch.mockResolvedValueOnce(json({ data: receipt }));
  const result = await read(candidate.requestId);
  expect(() => assertExactWriteRecoveryReviewCurrent(result, candidate.entryId)).not.toThrow();
});

it('invalidates a displayed exact receipt when a later allocation read is denied', async () => {
  await loseResponse();
  const candidate = await wardPrimaryTeamAllocationRecoveryCandidate(ward);
  fetch.mockResolvedValueOnce(json({ data: receipt }));
  const result = await read();
  expect(() => assertExactWriteRecoveryReviewCurrent(result, candidate.entryId)).not.toThrow();
  fetch.mockResolvedValueOnce(json({ error: { code: 'access_denied' } }, 403));
  await expect(read()).rejects.toMatchObject({ status: 403 });
  expect(() => assertExactWriteRecoveryReviewCurrent(result, candidate.entryId)).toThrow();
  expect(entries()[0].reviewed).toBe(false);
  await expect(acknowledgeWriteReview(candidate.entryId, principal)).rejects.toMatchObject({ status: 409 });
});
