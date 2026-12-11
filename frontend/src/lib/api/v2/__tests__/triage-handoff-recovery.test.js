import { createHash, webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clockNetwork, clockToken } from '@/features/auth/__tests__/clock-fixtures';
import { clinicHandoffInputDigest, originalClinicHandoffReceipt } from '@/features/triage/api/clinicHandoffReceipt';
import { networkApi } from '@/features/settings/network/api';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Request } from '../client';
import { bindNetworkAccessGuard } from '../networkAccessGuard';
import {
  acknowledgeWriteReview,
  activateWriteUncertainty,
  assertExactWriteRecoveryReviewCurrent,
  getWriteUncertaintySnapshot,
  resetWriteUncertaintyForTests,
  triageHandoffCommandRecoveryCandidate,
  WRITE_UNCERTAINTY_KEY,
} from '../writeUncertainty';

const id = (suffix) => 'a9800000-0000-4000-8000-' + String(suffix).padStart(12, '0');
const actor = { id: id(1), facility_id: id(2), active_profile: 'hospital' };
const triage = id(3), requestId = id(4), patient = id(8), visit = id(9), appointment = id(10);
const target = { path: '/api/v2/triage/{id}/clinic-handoff', pathParams: { id: triage } };
const receipt = {
  path: '/api/v2/triage/{id}/clinic-handoff/receipts/{client_request_id}',
  pathParams: { id: triage, client_request_id: requestId },
};
const input = {
  client_request_id: requestId, clinic_id: id(5), service_id: id(6),
  starts_at: '2038-06-02T09:00:00.000Z', ends_at: '2038-06-02T09:30:00.120000500Z',
  manual_booking_reason: 'Synthetic booking reason – review',
};
const json = (data) => new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
let oldRuntime;
let reply;

beforeEach(async () => {
  __resetV2ApiClientForTests();
  vi.stubGlobal('crypto', webcrypto);
  oldRuntime = window.__HMS_RUNTIME_CONFIG__;
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  const token = clockToken();
  configureV2ApiClient({ getAccessToken: () => token.access_token, getFacilityCode: () => 'HMS' });
  const transport = getV2ClientScopeKey();
  const authority = 'triage-actor-authority';
  const guard = bindNetworkAccessGuard({ transportScope: transport, authorityScope: authority, principal: actor });
  activateWriteUncertainty(actor, { transport, authority });
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    if (new URL(url).pathname === '/api/v2/auth/network-access') return json(clockNetwork());
    if (options.method === 'POST') throw new TypeError('Synthetic loss');
    return json(reply);
  }));
  guard.update({ confirmed: true, decision: await networkApi.current() });
});

afterEach(() => {
  __resetV2ApiClientForTests();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = oldRuntime;
});

it('matches the 044 typed digest without losing stored precision', async () => {
  const wire = {
    client_request_id: requestId,
    clinic_id: id(5),
    service_id: id(6),
    session_id: null,
    practitioner_user_id: null,
    starts_at: '2038-06-02T09:00:00Z',
    ends_at: '2038-06-02T09:30:00.120000500Z',
    overbook_reason: null,
    manual_booking_reason: input.manual_booking_reason,
  };
  await expect(clinicHandoffInputDigest(input)).resolves.toBe(createHash('sha256').update(JSON.stringify(wire)).digest('hex'));
  expect(await clinicHandoffInputDigest({ ...input, ends_at: '2038-06-02T09:30:00.120000501Z' })).not.toBe(await clinicHandoffInputDigest(input));
});

it('restores only opaque proof and needs the exact fresh original receipt before acknowledgment', async () => {
  const result = {
    triage_id: triage, visit_id: visit, appointment_id: appointment, patient_id: patient,
    facility_id: actor.facility_id, recorded_by_user_id: actor.id, client_request_id: requestId,
    input_digest: await clinicHandoffInputDigest(input),
  };
  await expect(v2Request({ ...target, method: 'POST', body: input })).rejects.toMatchObject({ status: 0 });
  expect(sessionStorage.getItem(WRITE_UNCERTAINTY_KEY)).not.toContain(input.manual_booking_reason);
  expect(sessionStorage.getItem(WRITE_UNCERTAINTY_KEY)).not.toContain(triage);
  const candidate = await triageHandoffCommandRecoveryCandidate(triage);
  expect(candidate).toMatchObject({ requestId });
  expect(await triageHandoffCommandRecoveryCandidate(id(11))).toBeNull();

  resetWriteUncertaintyForTests({ preserveStorage: true });
  activateWriteUncertainty(actor, { transport: getV2ClientScopeKey(), authority: 'triage-actor-authority' });
  await vi.waitFor(() => expect(getWriteUncertaintySnapshot().entries).toHaveLength(1));
  expect(await triageHandoffCommandRecoveryCandidate(triage)).toEqual(candidate);

  reply = result;
  const ordinary = await v2Request(target);
  expect(() => assertExactWriteRecoveryReviewCurrent(ordinary, candidate.entryId)).toThrow();
  for (const invalid of [
    { input_digest: 'af'.repeat(32) }, { facility_id: id(12) },
    { recorded_by_user_id: id(13) }, { client_request_id: id(14) },
  ]) {
    reply = { ...result, ...invalid };
    const forged = await v2Request(receipt);
    expect(() => assertExactWriteRecoveryReviewCurrent(forged, candidate.entryId)).toThrow();
  }
  expect(() => originalClinicHandoffReceipt(result, { principal: actor, triageId: triage, requestId, patientId: id(15), visitId: visit })).toThrow();
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);

  reply = result;
  const saved = await v2Request(receipt);
  expect(() => assertExactWriteRecoveryReviewCurrent(saved, candidate.entryId)).not.toThrow();
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(true);
  await acknowledgeWriteReview(candidate.entryId, actor);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});
