import { webcrypto } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/client';
import {
  acknowledgeWriteReview, activateWriteUncertainty, assertExactWriteRecoveryReviewCurrent,
  configuredChartPublicationRecoveryCandidate, getWriteUncertaintySnapshot,
  resetWriteUncertaintyForTests, WRITE_UNCERTAINTY_KEY,
} from '@/lib/api/v2/writeUncertainty';
import { bindModeledNetworkGuard } from '@/tests/networkClockModel';
import { chartApi } from '../api';

const root = '/api/v2/clinical/configured-chart-templates';
const actorId = 'c94da29b-f816-40a8-a1fa-6e0767a22685';
const templateId = '50e1b71a-2ab3-4b8d-a27c-bcbec6d16168';
const requestId = '47255d85-f63a-478f-b921-d669c56a3487';
const principal = {
  id: actorId,
  facility_id: 'b12f70f0-6060-4579-b3b4-ff41546e11cf',
  active_profile: 'hospital',
  session_version: 1,
  permission_version: 1,
};
const authority = 'synthetic-chart-publication-authority';
const storedSchema = {
  title: 'Synthetic publication',
  scope: 'admission',
  fields: [{ key: 'reading', label: 'Reading', required: true, rule: { kind: 'numeric', bounds: { unit: 'mL', min: 0 } } }],
};
const publishedSchema = {
  ...storedSchema,
  fields: [{ ...storedSchema.fields[0], show_when: null, rule: { kind: 'numeric', bounds: {
    unit: 'mL', min: 0, max: null, critical_low: null, critical_high: null, inclusive_critical: false,
  } } }],
};
const template = { id: templateId, version: 2, active: true, published_at: '2026-12-10T08:00:00Z', schema: publishedSchema };
const receipt = { client_request_id: requestId, published_by_user_id: actorId, template };
const respond = data => new Response(JSON.stringify({ data, meta: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
let binding;
let runtime;

afterEach(() => {
  binding?.release();
  __resetV2ApiClientForTests();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

it('uses only an actor and input-matched publication receipt after reload and requires separate acknowledgment', async () => {
  runtime = window.__HMS_RUNTIME_CONFIG__;
  vi.stubGlobal('crypto', webcrypto);
  __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  configureV2ApiClient({ getAccessToken: () => 'synthetic', getFacilityCode: () => 'HMS', canUseSession: () => true, canRefreshSession: () => false });
  const transport = getV2ClientScopeKey();
  binding = bindModeledNetworkGuard({ transportScope: transport, authorityScope: authority, principal, readOwnerValue: 'synthetic-chart-owner' });
  binding.update({ confirmed: true, decision: { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 } });
  activateWriteUncertainty(principal, { authority, transport });
  const initial = getWriteUncertaintySnapshot();
  await vi.waitFor(() => expect(getWriteUncertaintySnapshot()).not.toBe(initial));
  vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('Synthetic lost response')));

  await expect(chartApi.publish(templateId, { client_request_id: requestId, expected_version: 1, active: true, schema: storedSchema })).rejects.toThrow();
  expect(sessionStorage.getItem(WRITE_UNCERTAINTY_KEY)).not.toContain('Synthetic publication');
  resetWriteUncertaintyForTests({ preserveStorage: true });
  activateWriteUncertainty(principal, { authority, transport });
  await vi.waitFor(() => expect(getWriteUncertaintySnapshot().entries).toHaveLength(1));
  const candidate = await configuredChartPublicationRecoveryCandidate();
  expect(candidate).toEqual({ entryId: getWriteUncertaintySnapshot().entries[0].id, requestId });

  fetch.mockResolvedValueOnce(respond(template));
  await chartApi.template(templateId);
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  fetch.mockResolvedValueOnce(respond({ ...receipt, published_by_user_id: templateId }));
  await expect(chartApi.originalPublication(requestId, actorId)).rejects.toThrow();
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  fetch.mockResolvedValueOnce(respond({ ...receipt, template: { ...template, active: false } }));
  const mismatched = await chartApi.originalPublication(requestId, actorId);
  expect(() => assertExactWriteRecoveryReviewCurrent(mismatched.response, candidate.entryId)).toThrow();
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);

  fetch.mockResolvedValueOnce(respond(receipt));
  const result = await chartApi.originalPublication(requestId, actorId);
  expect(result.receipt).toEqual(receipt);
  assertExactWriteRecoveryReviewCurrent(result.response, candidate.entryId);
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(true);
  expect(new URL(fetch.mock.calls.at(-1)[0]).pathname).toBe(`${root}/publication-requests/${requestId}`);
  expect(fetch.mock.calls.filter(([, options]) => options.method === 'PUT')).toHaveLength(1);
  await acknowledgeWriteReview(candidate.entryId, principal);
  expect(getWriteUncertaintySnapshot().entries).toEqual([]);
});
