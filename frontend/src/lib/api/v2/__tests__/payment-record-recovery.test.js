import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clockNetwork, clockToken } from '@/features/auth/__tests__/clock-fixtures';
import { networkApi } from '@/features/settings/network/api';
import { billingApi } from '../../billing';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Request } from '../client';
import { bindNetworkAccessGuard } from '../networkAccessGuard';
import {
  acknowledgeWriteReview, activateWriteUncertainty, assertExactWriteRecoveryReviewCurrent,
  getWriteUncertaintySnapshot, paymentRecordRecoveryCandidate, resetWriteUncertaintyForTests,
} from '../writeUncertainty';

const actor = { id: 'ee02368d-b034-4c20-be41-2c3873272596', facility_id: 'fc044b20-61d4-4606-baca-02885a744950', active_profile: 'hospital' };
const invoiceId = '29c0d6c8-94a3-4e46-82a2-c34683a8662b';
const requestId = 'b6525d56-29d8-4d05-91e6-526216eba3bd';
const sessionId = '5f21d663-435e-4325-ba43-072228c34929';
const otherId = 'b5b1333f-8f29-4e10-8f0f-a60f510611ee';
const body = { client_request_id: requestId, invoice_id: invoiceId, amount_minor: 7125, method: 'cash', cash_session_id: sessionId };
const result = { id: '70735702-4b1e-4cb0-85b3-a64b6a16cf34', receipt_number: 'RCT-TEST', currency: 'GHS', status: 'recorded', paid_at: '2026-01-15T12:00:00Z' };
const original = { actor_user_id: actor.id, reviewed_input: body, result };
const post = { method: 'POST', path: '/api/v2/billing/payments', body };
const receiptRead = {
  path: '/api/v2/billing/invoices/{id}/payment-requests/{client_request_id}',
  pathParams: { id: invoiceId, client_request_id: requestId },
};
const previousConfig = window.__HMS_RUNTIME_CONFIG__;
const json = (payload, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
let postResponse;
let readResponse;

beforeEach(async () => {
  __resetV2ApiClientForTests();
  vi.stubGlobal('crypto', webcrypto);
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  const token = clockToken();
  configureV2ApiClient({ getAccessToken: () => token.access_token, getFacilityCode: () => 'HMS' });
  const transport = getV2ClientScopeKey();
  const authority = 'payment-authority';
  const guard = bindNetworkAccessGuard({ transportScope: transport, authorityScope: authority, principal: actor });
  activateWriteUncertainty(actor, { transport, authority });
  postResponse = null;
  readResponse = null;
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    if (new URL(url).pathname === '/api/v2/auth/network-access') return json({ data: clockNetwork() });
    if (options.method === 'POST') {
      if (!postResponse) throw new TypeError('Synthetic response loss');
      return json(postResponse);
    }
    return readResponse();
  }));
  guard.update({ confirmed: true, decision: await networkApi.current() });
});

afterEach(() => {
  __resetV2ApiClientForTests();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = previousConfig;
});

it('requires the original actor, invoice, command and exact input before acknowledging a lost payment response', async () => {
  await expect(v2Request(post)).rejects.toMatchObject({ status: 0 });
  const candidate = await paymentRecordRecoveryCandidate(invoiceId);
  expect(candidate).toMatchObject({ requestId });
  expect(await paymentRecordRecoveryCandidate(otherId)).toBeNull();

  readResponse = () => json({ data: [{ ...result, invoice_id: invoiceId }] });
  await v2Request({ path: post.path });
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);

  readResponse = () => json({ error: { code: 'payment_command_not_found' } }, 404);
  await expect(v2Request(receiptRead)).rejects.toMatchObject({ status: 404 });
  await expect(v2Request({ ...post, body: { ...body, client_request_id: otherId } }))
    .rejects.toMatchObject({ data: { error: { code: 'write_review_required' } } });

  for (const invalid of [
    { ...original, actor_user_id: otherId },
    { ...original, reviewed_input: { ...body, invoice_id: otherId } },
    { ...original, reviewed_input: { ...body, client_request_id: otherId } },
    { ...original, reviewed_input: { ...body, cash_session_id: otherId } },
    { ...original, reviewed_input: { ...body, amount_minor: body.amount_minor + 1 } },
  ]) {
    readResponse = () => json({ data: invalid });
    const wrong = await v2Request(receiptRead);
    expect(() => assertExactWriteRecoveryReviewCurrent(wrong, candidate.entryId)).toThrow();
  }

  resetWriteUncertaintyForTests({ preserveStorage: true });
  activateWriteUncertainty(actor, { transport: getV2ClientScopeKey(), authority: 'payment-authority' });
  await vi.waitFor(() => expect(getWriteUncertaintySnapshot().entries).toHaveLength(1));
  expect(await paymentRecordRecoveryCandidate(invoiceId)).toEqual(candidate);

  readResponse = () => json({ data: original });
  const receipt = await v2Request(receiptRead);
  expect(() => assertExactWriteRecoveryReviewCurrent(receipt, candidate.entryId)).not.toThrow();
  await acknowledgeWriteReview(candidate.entryId, actor);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});

it.each(['recorded', 'void'])('validates exact replay when the live payment is %s', async (status) => {
  const data = { ...result, invoice_id: invoiceId, amount_minor: body.amount_minor, method: body.method };
  postResponse = { data: { ...data, command_receipt: { ...original, actor_user_id: otherId } } };
  const record = () => billingApi.recordPayment(invoiceId, body, { actorId: actor.id });
  await expect(record()).rejects.toMatchObject({ data: { error: { code: 'write_response_unconfirmed' } } });
  expect(await paymentRecordRecoveryCandidate(invoiceId)).toMatchObject({ requestId });

  postResponse = { data: { ...data, status, currency: 'EUR', command_receipt: original } };
  await expect(record()).rejects.toMatchObject({ data: { error: { code: 'write_response_unconfirmed' } } });
  expect(await paymentRecordRecoveryCandidate(invoiceId)).toMatchObject({ requestId });

  postResponse = { data: { ...data, status, command_receipt: original } };
  await expect(record()).resolves.toMatchObject({ id: result.id, status, command_receipt: original });
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});
