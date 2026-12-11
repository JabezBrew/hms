import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clockNetwork, clockToken } from '@/features/auth/__tests__/clock-fixtures';
import { networkApi } from '@/features/settings/network/api';
import { BILLING_CATALOG_CHANGE_PATH, BILLING_CATALOG_METADATA_PATH } from '@/features/billing/api/billingCatalogMetadata';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Request } from '../client';
import { bindNetworkAccessGuard } from '../networkAccessGuard';
import {
  acknowledgeWriteReview, activateWriteUncertainty, assertExactWriteRecoveryReviewCurrent,
  billingCatalogMetadataRecoveryCandidate, getWriteUncertaintySnapshot, WRITE_UNCERTAINTY_KEY,
} from '../writeUncertainty';

const actor = { id: 'a5d6123f-7fd7-4d99-96f3-b70305aa76f3', facility_id: '95513efd-f0ed-4584-b779-1a9221bf50eb', active_profile: 'hospital' };
const requestId = 'd2a27ccf-02d7-45d5-8f3e-a2d5396523b4';
const serviceId = '301fc060-d30b-4ffc-b4f0-a1c7b9f77c4f';
const oldRuntime = window.__HMS_RUNTIME_CONFIG__;
const json = (data) => new Response(JSON.stringify({ data }), { headers: { 'Content-Type': 'application/json' } });
let reply;

beforeEach(async () => {
  __resetV2ApiClientForTests();
  vi.stubGlobal('crypto', webcrypto);
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  const token = clockToken();
  configureV2ApiClient({ getAccessToken: () => token.access_token, getFacilityCode: () => 'HMS' });
  const transport = getV2ClientScopeKey();
  const authority = 'synthetic-billing-catalog-authority';
  const binding = bindNetworkAccessGuard({ transportScope: transport, authorityScope: authority, principal: actor });
  activateWriteUncertainty(actor, { transport, authority });
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    if (new URL(url).pathname.endsWith('/auth/network-access')) return json(clockNetwork());
    if (options.method === 'POST') throw new TypeError('Synthetic transport loss');
    return json(reply);
  }));
  binding.update({ confirmed: true, decision: await networkApi.current() });
});

afterEach(() => {
  __resetV2ApiClientForTests();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = oldRuntime;
});

it('acknowledges only the original actor-bound catalog receipt after a lost response', async () => {
  const change = {
    action: 'correct_service', id: serviceId, expected_version: 2, name: 'Reviewed service',
    description: 'Synthetic reviewed label', category: { action: 'retain' },
  };
  const body = { client_request_id: requestId, change };
  const service = { id: serviceId, code: 'CONSULT', service_kind: 'consultation', name: change.name,
    description: change.description, active: true, category_id: null, version: 3 };
  const receipt = { recorded_by_user_id: actor.id, reviewed_input: body, changed: true,
    result: { kind: 'service', service } };
  const read = { path: `${BILLING_CATALOG_CHANGE_PATH}/{request_id}`, pathParams: { request_id: requestId } };

  await expect(v2Request({ method: 'POST', path: BILLING_CATALOG_CHANGE_PATH, body })).rejects.toMatchObject({ status: 0 });
  const candidate = await billingCatalogMetadataRecoveryCandidate();
  expect(candidate.requestId).toBe(requestId);
  expect(sessionStorage.getItem(WRITE_UNCERTAINTY_KEY)).not.toContain(change.description);

  reply = service;
  await v2Request({ path: `${BILLING_CATALOG_METADATA_PATH}/services/{id}`, pathParams: { id: serviceId } });
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  reply = { ...receipt, recorded_by_user_id: serviceId };
  const peer = await v2Request(read);
  expect(() => assertExactWriteRecoveryReviewCurrent(peer, candidate.entryId)).toThrow();

  reply = { ...receipt, reviewed_input: { ...body, change: { ...change, description: 'Different' } },
    result: { kind: 'service', service: { ...service, description: 'Different' } } };
  const different = await v2Request(read);
  expect(() => assertExactWriteRecoveryReviewCurrent(different, candidate.entryId)).toThrow();

  reply = receipt;
  const original = await v2Request(read);
  expect(() => assertExactWriteRecoveryReviewCurrent(original, candidate.entryId)).not.toThrow();
  await acknowledgeWriteReview(candidate.entryId, actor);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});
