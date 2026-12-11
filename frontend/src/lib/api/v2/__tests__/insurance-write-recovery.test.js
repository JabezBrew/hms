import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clockNetwork, clockToken } from '@/features/auth/__tests__/clock-fixtures';
import { networkApi } from '@/features/settings/network/api';
import { INSURANCE_CHANGE_PATH } from '@/features/billing/api/insuranceLifecycle';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Request } from '../client';
import { bindNetworkAccessGuard } from '../networkAccessGuard';
import { acknowledgeWriteReview, activateWriteUncertainty, assertExactWriteRecoveryReviewCurrent, getWriteUncertaintySnapshot, insuranceChangeRecoveryCandidate, WRITE_UNCERTAINTY_KEY } from '../writeUncertainty';

const actor = { id: 'a5d6123f-7fd7-4d99-96f3-b70305aa76f3', facility_id: '95513efd-f0ed-4584-b779-1a9221bf50eb', active_profile: 'hospital' };
const requestId = 'd2a27ccf-02d7-45d5-8f3e-a2d5396523b4';
const patientId = 'ea08fc96-8a24-4920-af81-89eed2ee96ad';
const recordId = '301fc060-d30b-4ffc-b4f0-a1c7b9f77c4f';
const planId = '9014ab38-583d-4bdd-90cd-ca1fa17adb58';
const oldRuntime = window.__HMS_RUNTIME_CONFIG__;
const json = (data) => new Response(JSON.stringify({ data }), { headers: { 'Content-Type': 'application/json' } });
let reply;

beforeEach(async () => {
  __resetV2ApiClientForTests(); vi.stubGlobal('crypto', webcrypto);
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  const token = clockToken();
  configureV2ApiClient({ getAccessToken: () => token.access_token, getFacilityCode: () => 'HMS' });
  const transport = getV2ClientScopeKey(), authority = 'synthetic-insurance-authority';
  const binding = bindNetworkAccessGuard({ transportScope: transport, authorityScope: authority, principal: actor });
  activateWriteUncertainty(actor, { transport, authority });
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    if (new URL(url).pathname.endsWith('/auth/network-access')) return json(clockNetwork());
    if (options.method === 'POST') throw new TypeError('Synthetic loss');
    return json(reply);
  }));
  binding.update({ confirmed: true, decision: await networkApi.current() });
});

afterEach(() => {
  __resetV2ApiClientForTests(); vi.unstubAllGlobals(); window.__HMS_RUNTIME_CONFIG__ = oldRuntime;
});

it('isolates reported identifiers and recovers only the original reviewed input and actor', async () => {
  const fields = { kind: 'patient_policy', patient_id: patientId, plan_id: planId, policy_number: 'SYNTHETIC', member_id: null,
    subscriber_number: null, valid_from: '2026-01-01', valid_until: null };
  const body = { client_request_id: requestId, id: recordId, expected_version: 2, is_active: false, fields };
  const saved = { id: recordId, version: 3, is_active: false, fields };
  const receipt = { client_request_id: requestId, recorded_by_user_id: actor.id, reviewed_input: body, result: saved };
  const read = { path: `${INSURANCE_CHANGE_PATH}/{request_id}`, pathParams: { request_id: requestId } };

  await expect(v2Request({ method: 'POST', path: INSURANCE_CHANGE_PATH, body })).rejects.toMatchObject({ status: 0 });
  const candidate = await insuranceChangeRecoveryCandidate();
  expect(candidate.requestId).toBe(requestId);
  expect(sessionStorage.getItem(WRITE_UNCERTAINTY_KEY)).not.toContain('SYNTHETIC');

  reply = saved;
  await v2Request({ path: '/api/v2/billing/insurance-administration/{kind}/{id}', pathParams: { kind: 'patient_policy', id: recordId } });
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  reply = { ...receipt, recorded_by_user_id: planId };
  const outsider = await v2Request(read);
  expect(() => assertExactWriteRecoveryReviewCurrent(outsider, candidate.entryId)).toThrow();

  const different = { ...fields, policy_number: 'OTHER' };
  reply = { ...receipt, reviewed_input: { ...body, fields: different }, result: { ...saved, fields: different } };
  const changed = await v2Request(read);
  expect(() => assertExactWriteRecoveryReviewCurrent(changed, candidate.entryId)).toThrow();

  reply = receipt;
  const original = await v2Request(read);
  expect(() => assertExactWriteRecoveryReviewCurrent(original, candidate.entryId)).not.toThrow();
  await acknowledgeWriteReview(candidate.entryId, actor);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});
