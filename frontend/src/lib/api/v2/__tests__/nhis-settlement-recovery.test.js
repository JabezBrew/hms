import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clockNetwork, clockToken } from '@/features/auth/__tests__/clock-fixtures';
import { networkApi } from '@/features/settings/network/api';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Request } from '../client';
import { bindNetworkAccessGuard } from '../networkAccessGuard';
import { acknowledgeWriteReview, activateWriteUncertainty, assertExactWriteRecoveryReviewCurrent, getWriteUncertaintySnapshot, nhisSettlementCommandRecoveryCandidate, resetWriteUncertaintyForTests } from '../writeUncertainty';

const actor = { id: 'd36a5f0d-7dcc-47b7-a108-edfd8f64a0df', facility_id: '19a0fdef-4c95-4078-8526-65907423a1bc', active_profile: 'hospital' };
const id = 'b70d3d5c-d063-43cd-a663-ae03a7dc25cb';
const batchId = 'ab26fdf6-db16-4d32-8856-a2530833a744';
const claimId = '011c7317-9df2-475f-83e2-a342fa2e53c5';
const checksum = '3a'.repeat(32);
const timestamp = '2026-01-15T12:00:00Z';
const oldRuntime = window.__HMS_RUNTIME_CONFIG__;
const json = (data) => new Response(JSON.stringify({ data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
let reply;

beforeEach(async () => {
  __resetV2ApiClientForTests();
  vi.stubGlobal('crypto', webcrypto);
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  const token = clockToken();
  configureV2ApiClient({ getAccessToken: () => token.access_token, getFacilityCode: () => 'HMS' });
  const transport = getV2ClientScopeKey();
  const authority = 'synthetic-authority';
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

it.each(['submission', 'remittance'])('requires the exact %s response, actor, request and input before recovery', async (kind) => {
  const submission = kind === 'submission';
  const body = submission
    ? { client_request_id: id, expected_export_checksum: checksum, submission_reference: 'PAYER-REF' }
    : { client_request_id: id, batch_id: batchId, reference: 'PAYER-REF', currency: 'GHS', total_paid_minor: 5001, allocations: [{ claim_id: claimId, expected_payer_receivable_minor: 10000, paid_amount_minor: 5001, paid_date: '2026-01-15' }] };
  const post = submission
    ? { path: '/api/v2/nhis/batches/{id}/record-submission', pathParams: { id: batchId } }
    : { path: '/api/v2/nhis/remittance-imports' };
  const receipt = submission
    ? { path: '/api/v2/nhis/submission-receipts/{request_id}', pathParams: { request_id: id } }
    : { path: '/api/v2/nhis/remittance-imports/{id}/receipt', pathParams: { id } };
  const result = submission
    ? { batch_id: batchId, batch_number: 'SYNTHETIC', export_checksum: checksum, submission_reference: 'PAYER-REF', submitted_at: timestamp, status: 'submitted' }
    : { id, batch_id: batchId, reference: 'PAYER-REF', status: 'imported', currency: 'GHS', total_paid_minor: 5001, imported_at: timestamp };
  const original = { client_request_id: id, recorded_by_user_id: actor.id, reviewed_input: body, result };

  await expect(v2Request({ ...post, method: 'POST', body })).rejects.toMatchObject({ status: 0 });
  const recovery = await nhisSettlementCommandRecoveryCandidate();
  expect(recovery).toMatchObject({ kind, requestId: id });

  reply = [result];
  await v2Request({ path: '/api/v2/nhis/remittance-imports' });
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);

  reply = { ...original, recorded_by_user_id: claimId };
  const wrongActor = await v2Request(receipt);
  expect(() => assertExactWriteRecoveryReviewCurrent(wrongActor, recovery.entryId)).toThrow();
  const referenceKey = submission ? 'submission_reference' : 'reference';
  reply = { ...original, reviewed_input: { ...body, [referenceKey]: 'CHANGED' }, result: { ...result, [referenceKey]: 'CHANGED' } };
  const wrongInput = await v2Request(receipt);
  expect(() => assertExactWriteRecoveryReviewCurrent(wrongInput, recovery.entryId)).toThrow();

  resetWriteUncertaintyForTests({ preserveStorage: true });
  activateWriteUncertainty(actor, { transport: getV2ClientScopeKey(), authority: 'synthetic-authority' });
  await vi.waitFor(() => expect(getWriteUncertaintySnapshot().entries).toHaveLength(1));
  expect(await nhisSettlementCommandRecoveryCandidate()).toEqual(recovery);
  expect(() => assertExactWriteRecoveryReviewCurrent(wrongInput, recovery.entryId)).toThrow();

  reply = original;
  const saved = await v2Request(receipt);
  expect(() => assertExactWriteRecoveryReviewCurrent(saved, recovery.entryId)).not.toThrow();
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(true);
  await acknowledgeWriteReview(recovery.entryId, actor);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});
