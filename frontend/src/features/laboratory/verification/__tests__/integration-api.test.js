// Requires the actual coordinator-owned V3 opt-in, generated client and session
// modules. Network time is explicitly modeled; this is not native auth evidence.
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { configureV2ApiClient, __resetV2ApiClientForTests, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { bindModeledNetworkGuard } from '@/tests/networkClockModel';
import { activateWriteUncertainty, getWriteUncertaintySnapshot } from '@/lib/api/v2/writeUncertainty';
import { verificationApi, currentVerificationRead, uncertainVerificationFailure } from '../api';
import { verificationTransportReady } from '../transport';
import { actorId, facilityId, resultId, orderId, integrationResult, integrationOrder, integrationJson } from './integration-fixtures';

const runtime = window.__HMS_RUNTIME_CONFIG__, originalFetch = globalThis.fetch;
let binding;
beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto); __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
  configureV2ApiClient({ getAccessToken: () => 'synthetic-verification-token', getFacilityCode: () => 'HMS', canRefreshSession: () => false, canUseSession: () => true });
  const principal = { id: actorId, facility_id: facilityId, active_profile: 'hospital', session_version: 1, permission_version: 1 }, transport = getV2ClientScopeKey(), authority = 'synthetic-verification-authority';
  binding = bindModeledNetworkGuard({ transportScope: transport, authorityScope: authority, principal, readOwnerValue: 'synthetic-verification-owner' });
  binding.update({ confirmed: true, decision: { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 } });
  activateWriteUncertainty(principal, { authority, transport }); const initializing = getWriteUncertaintySnapshot();
  await vi.waitFor(() => expect(getWriteUncertaintySnapshot()).not.toBe(initializing));
  globalThis.fetch = vi.fn();
});
afterEach(() => { binding?.release(); __resetV2ApiClientForTests(); vi.unstubAllGlobals(); globalThis.fetch = originalFetch; window.__HMS_RUNTIME_CONFIG__ = runtime; });
it('requires the actual opt-in and loads exact raw result and order reads with their signal', async () => {
  expect(verificationTransportReady()).toBe(true);
  const signal = new AbortController().signal;
  fetch.mockResolvedValueOnce(integrationJson({ data: integrationResult() })); const result = await verificationApi.readResult(resultId, { signal });
  expect(currentVerificationRead(result)).toBe(true); expect(currentVerificationRead({ ...result })).toBe(false);
  fetch.mockResolvedValueOnce(integrationJson({ data: integrationOrder() })); await verificationApi.readOrder(orderId, { signal });
  expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([`/api/v2/laboratory/results/${resultId}`, `/api/v2/laboratory/orders/${orderId}`]);
  for (const [, request] of fetch.mock.calls) { expect(request.method).toBe('GET'); expect(request.body).toBeUndefined(); expect(request.signal).toBe(signal); }
});
it('admits exact same-test history during verification and rejects a different test', async () => {
  const [row] = integrationOrder().order_tests;
  const prior = { test_id: row.id, value: '4.2', unit: null, verified_at: '2026-11-04T08:00:00.123401Z' };
  const order = integrationOrder({
    patient_id: integrationResult().patient_id, ordered_at: '2026-11-04T08:00:00.123402Z',
    order_tests: [{ ...row, test_id: row.id, test: { ...row.test, id: row.id } }],
    patient_context: {
      patient_name: 'Synthetic context', date_of_birth: '1990-01-01', sex: 'female',
      ward_name: null, bed_number: null, clinic_name: null, ordering_clinician: null, prior_results: [prior],
    },
  });
  fetch.mockResolvedValueOnce(integrationJson({ data: order }));
  const review = await verificationApi.readOrder(orderId);
  expect(currentVerificationRead(review)).toBe(true);
  expect(review.patient_context.prior_results).toEqual([prior]);
  fetch.mockResolvedValueOnce(integrationJson({ data: {
    ...order, patient_context: { ...order.patient_context, prior_results: [{ ...prior, test_id: resultId }] },
  } }));
  await expect(verificationApi.readOrder(orderId)).rejects.toMatchObject({
    data: { error: { code: 'laboratory_observation_unavailable' } },
  });
});
it('uses the actual body-free single verification signature despite a supplied notes argument', async () => {
  fetch.mockResolvedValueOnce(integrationJson({ data: integrationResult({ status: 'verified', verification_eligibility: 'already_verified', verified_at: '2026-11-04T08:10:00Z', order_verification_eligibility: 'no_pending_results' }) }));
  await verificationApi.writeResult(resultId, { verificationNotes: 'Synthetic ignored unsupported single notes' });
  const [url, request] = fetch.mock.calls[0]; expect(new URL(url).pathname).toBe(`/api/v2/laboratory/results/${resultId}/verify`);
  expect(request.method).toBe('POST'); expect(request.body).toBeUndefined();
});
it('keeps whole-order verification whole-order and accepts a zero-count response without manufacturing a receipt', async () => {
  fetch.mockResolvedValueOnce(integrationJson({ data: { verified_count: 0, message: 'Synthetic count response' } }));
  const value = await verificationApi.writeOrder(orderId, { verificationNotes: '  Synthetic request notes  ' });
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ order_id: orderId, result_ids: [], verification_notes: 'Synthetic request notes' });
  expect(value).toEqual({ verified_count: 0, message: 'Synthetic count response' }); expect(value).not.toHaveProperty('receipt');
});
it('preserves a typed self-verification refusal without an uncertainty classification or synthetic rule state', async () => {
  fetch.mockResolvedValueOnce(integrationJson({ error: { code: 'lab_result_self_verification_denied', message: 'Synthetic server refusal' } }, 403));
  let original; try { await verificationApi.writeOrder(orderId); } catch (error) { original = error; }
  expect(original).toMatchObject({ status: 403, data: { error: { code: 'lab_result_self_verification_denied' } } });
  expect(uncertainVerificationFailure(original)).toBe(false); expect(original).not.toHaveProperty('order_verification_eligibility');
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0); expect(fetch).toHaveBeenCalledTimes(1);
});
it('accepts an actually verified single response with unavailable rule axes through the real pre-ack transport', async () => {
  fetch.mockResolvedValueOnce(integrationJson({ data: integrationResult({ status: 'verified', verified_at: '2026-11-04T08:10:00Z', verification_eligibility: 'unavailable', order_verification_eligibility: 'unavailable' }) }));
  const saved = await verificationApi.writeResult(resultId);
  expect(saved).toMatchObject({ status: 'verified', verification_eligibility: 'unavailable', order_verification_eligibility: 'unavailable' });
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0); expect(fetch).toHaveBeenCalledTimes(1);
});
it.each([{ status: 'verified', verified_at: null }, { status: 'entered', verified_at: '2026-11-04T08:10:00Z' }])('rejects unavailable rule facts without a confirmed saved outcome %j', async outcome => {
  fetch.mockResolvedValueOnce(integrationJson({ data: integrationResult({ ...outcome, verification_eligibility: 'unavailable', order_verification_eligibility: 'unavailable' }) }));
  await expect(verificationApi.writeResult(resultId)).rejects.toMatchObject({ data: { error: { code: 'write_response_unconfirmed' } } });
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(1);
});
it('does not treat a server failure sharing a local-validation code as a definite predispatch refusal', async () => {
  fetch.mockResolvedValueOnce(integrationJson({ error: { code: 'verification_notes_invalid', message: 'Synthetic server failure' } }, 500));
  let error; try { await verificationApi.writeOrder(orderId); } catch (caught) { error = caught; }
  expect(error.status).toBe(500); expect(uncertainVerificationFailure(error)).toBe(true);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(1); expect(fetch).toHaveBeenCalledTimes(1);
});
it.each(['closed-definition', 'missing-rule', 'negative-count'])('rejects malformed %s success before actual transport acknowledgment', async fault => {
  let data;
  if (fault === 'negative-count') data = { verified_count: -1, message: 'Synthetic malformed count' };
  else {
    data = integrationResult({ status: 'verified', verification_eligibility: 'already_verified', verified_at: '2026-11-04T08:10:00Z' });
    if (fault === 'closed-definition') data.ordered_definition.unexpected = 'Synthetic poison';
    else delete data.verification_eligibility;
  }
  fetch.mockResolvedValueOnce(integrationJson({ data }));
  const request = fault === 'negative-count' ? verificationApi.writeOrder(orderId) : verificationApi.writeResult(resultId);
  await expect(request).rejects.toMatchObject({ data: { error: { code: 'write_response_unconfirmed' } } });
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(1); expect(fetch).toHaveBeenCalledTimes(1);
});
it('refuses unsupported note length locally before any request, without claiming a server refusal', async () => {
  let error; try { await verificationApi.writeOrder(orderId, { verificationNotes: 'x'.repeat(121) }); } catch (caught) { error = caught; }
  expect(error.code).toBe('verification_notes_invalid'); expect(error.status).toBeUndefined(); expect(uncertainVerificationFailure(error)).toBe(false); expect(fetch).not.toHaveBeenCalled();
  const copy = Object.assign(new Error(error.message), error);
  expect(uncertainVerificationFailure(copy)).toBe(true);
  expect(uncertainVerificationFailure({ code: error.code })).toBe(true);
});
