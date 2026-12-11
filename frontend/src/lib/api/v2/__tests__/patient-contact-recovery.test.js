import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clockNetwork, clockToken } from '@/features/auth/__tests__/clock-fixtures';
import { networkApi } from '@/features/settings/network/api';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Request } from '../client';
import { bindNetworkAccessGuard } from '../networkAccessGuard';
import { patientContactFieldNames } from '../patientContactDetailsProjection';
import { acknowledgeWriteReview, activateWriteUncertainty, getWriteUncertaintySnapshot, WRITE_UNCERTAINTY_KEY } from '../writeUncertainty';

const actor = { id: 'a5d6123f-7fd7-4d99-96f3-b70305aa76f3', facility_id: '95513efd-f0ed-4584-b779-1a9221bf50eb', active_profile: 'hospital' };
const patientId = '2ae66423-af86-467b-aab9-b0d6b9270973';
const otherPatient = 'd48f0a17-d296-4fe6-9eb4-cc8ef3004103';
const contactPath = '/api/v2/patients/{id}/contact-details';
const oldRuntime = window.__HMS_RUNTIME_CONFIG__;
const json = data => new Response(JSON.stringify({ data }), { headers: { 'Content-Type': 'application/json' } });
function contactRecord(id, fields = {}) {
  return { patient_id: id, version: '0328e6b3-9ab5-4b09-88db-79fdaebdda99',
    ...Object.fromEntries(patientContactFieldNames.map(name => [name, null])), ...fields };
}
let reply;

beforeEach(async () => {
  __resetV2ApiClientForTests();
  vi.stubGlobal('crypto', webcrypto);
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  const token = clockToken();
  configureV2ApiClient({ getAccessToken: () => token.access_token, getFacilityCode: () => 'HMS' });
  const transport = getV2ClientScopeKey();
  const authority = 'synthetic-patient-contact-authority';
  const binding = bindNetworkAccessGuard({ transportScope: transport, authorityScope: authority, principal: actor });
  activateWriteUncertainty(actor, { transport, authority });
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    if (new URL(url).pathname.endsWith('/auth/network-access')) return json(clockNetwork());
    if (options.method === 'PATCH') throw new TypeError('Synthetic transport loss');
    return json(reply);
  }));
  binding.update({ confirmed: true, decision: await networkApi.current() });
});

afterEach(() => {
  __resetV2ApiClientForTests();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = oldRuntime;
});

it('requires the exact authorized contact projection to review an uncertain contact save', async () => {
  const email = 'synthetic@example.test';
  const body = { expected_version: null, email };
  const pathParams = { id: patientId };
  await expect(v2Request({ method: 'PATCH', path: contactPath, pathParams, body })).rejects.toMatchObject({ status: 0 });
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  expect(sessionStorage.getItem(WRITE_UNCERTAINTY_KEY)).not.toContain(patientId);
  expect(sessionStorage.getItem(WRITE_UNCERTAINTY_KEY)).not.toContain(email);

  reply = { id: patientId };
  await v2Request({ path: '/api/v2/patients/{id}', pathParams });
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);

  reply = contactRecord(otherPatient);
  await v2Request({ path: contactPath, pathParams: { id: otherPatient } });
  await v2Request({ path: contactPath, pathParams });
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);

  reply = { patient_id: patientId, email };
  await v2Request({ path: contactPath, pathParams });
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);

  reply = contactRecord(patientId, { email });
  await v2Request({ path: contactPath, pathParams });
  const [reviewed] = getWriteUncertaintySnapshot().entries;
  expect(reviewed.reviewed).toBe(true);
  await acknowledgeWriteReview(reviewed.id, actor);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});
