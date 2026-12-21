import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { scheduleInputDigest } from '@/features/referrals/scheduling/receipt';
import { bindModeledNetworkGuard } from '@/tests/networkClockModel';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Request } from '../client';
import { acknowledgeWriteReview, activateWriteUncertainty, getWriteUncertaintySnapshot, referralScheduleCommandRecoveryCandidate, resetWriteUncertaintyForTests, WRITE_UNCERTAINTY_KEY } from '../writeUncertainty';

const ids = Array.from({ length: 8 }, (_, n) => `94816400-0000-4000-8000-${String(n + 1).padStart(12, '0')}`);
const [actorId, facilityId, patientId, referralId, requestId, appointmentId, clinicId, otherId] = ids;
const principal = { id: actorId, facility_id: facilityId, active_profile: 'hospital' };
const target = { patientId, id: referralId };
const scope = { patient_id: patientId, referral_id: referralId };
const paths = '/api/v2/patients/{patient_id}/referrals/{referral_id}/scheduling';
const input = { client_request_id: requestId, expected_referral_updated_at: '2026-12-10T01:09:10Z', starts_at: '2026-12-10T02:10:00Z', ends_at: '2026-12-10T02:40:00Z', clinic_id: clinicId, manual_booking_reason: 'Synthetic private review notes' };
const runtime = window.__HMS_RUNTIME_CONFIG__;

const post = body => v2Request({ method: 'POST', path: `${paths}/commands`, pathParams: scope, body });
const readReceipt = () => v2Request({ method: 'GET', path: `${paths}/requests/{request_id}`, pathParams: { ...scope, request_id: requestId } });
const json = data => new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });

function activate() {
  activateWriteUncertainty(principal, { authority: 'synthetic-referral-schedule-authority', transport: getV2ClientScopeKey() });
}

beforeEach(() => {
  __resetV2ApiClientForTests();
  vi.stubGlobal('crypto', webcrypto);
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
  configureV2ApiClient({ getAccessToken: () => 'SYNTHETIC-REFERRAL-RECEIPT', getFacilityCode: () => 'QA', canRefreshSession: () => false });
  bindModeledNetworkGuard({ transportScope: getV2ClientScopeKey(), authorityScope: 'synthetic-referral-schedule-authority', principal }).update({ confirmed: true, decision: { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 } });
  activate();
  vi.stubGlobal('fetch', vi.fn());
});

afterEach(() => {
  __resetV2ApiClientForTests();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

async function originalReceipt(patch = {}) {
  return {
    client_request_id: requestId, patient_id: patientId, referral_id: referralId, recorded_by_user_id: actorId,
    input_digest: await scheduleInputDigest(input), recorded_at: input.starts_at, replayed: false,
    appointment: { id: appointmentId, clinic_id: clinicId, session_id: null, service_id: null, practitioner_user_id: null,
      starts_at: input.starts_at, ends_at: input.ends_at, overbook_reason_present: false, manual_booking_reason_present: true },
    ...patch,
  };
}

async function loseOriginalReply() {
  fetch.mockRejectedValueOnce(new TypeError('Synthetic booking response loss'));
  await expect(post(input)).rejects.toMatchObject({ status: 0 });
  await vi.waitFor(() => expect(getWriteUncertaintySnapshot().entries).toHaveLength(1));
}

it('keeps the full submitted body bound to a retained UUID for explicit replay', async () => {
  await loseOriginalReply();
  await expect(post({ ...input, manual_booking_reason: 'Changed synthetic text' })).rejects.toMatchObject({ status: 409 });
  await expect(post({ ...input, ignored_extra: 'Synthetic unrecognized content' })).rejects.toMatchObject({ status: 409 });
  expect(fetch).toHaveBeenCalledTimes(1);
  fetch.mockResolvedValueOnce(json(await originalReceipt({ replayed: true })));
  await post(input);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});

it('recovers only the exact actor and digest after clearing RAM, then separately acknowledges', async () => {
  await loseOriginalReply();
  const marker = sessionStorage.getItem(WRITE_UNCERTAINTY_KEY);
  for (const privateValue of [input.manual_booking_reason, patientId, referralId, clinicId, input.starts_at]) {
    expect(marker).not.toContain(privateValue);
  }
  resetWriteUncertaintyForTests({ preserveStorage: true });
  activate();
  await vi.waitFor(() => expect(getWriteUncertaintySnapshot().entries).toHaveLength(1));
  expect(await referralScheduleCommandRecoveryCandidate({ ...target, id: otherId })).toBeNull();
  const candidate = await referralScheduleCommandRecoveryCandidate(target);
  expect(candidate.requestId).toBe(requestId);

  fetch.mockResolvedValueOnce(json({ id: referralId, patient_id: patientId, status: 'scheduled', scheduled_appointment_id: appointmentId }));
  await v2Request({ method: 'GET', path: '/api/v2/referrals/{id}', pathParams: { id: referralId } });
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  fetch.mockResolvedValueOnce(json(await originalReceipt({ recorded_by_user_id: otherId })));
  await readReceipt();
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  fetch.mockResolvedValueOnce(json(await originalReceipt({ input_digest: '0'.repeat(64) })));
  await readReceipt();
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  fetch.mockResolvedValueOnce(json(await originalReceipt()));
  await readReceipt();
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(true);
  await acknowledgeWriteReview(candidate.entryId, principal);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});
