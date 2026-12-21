import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { bindModeledNetworkGuard } from '@/tests/networkClockModel';
import { recordTriageVitals } from '../api/assessment';

const runtime = window.__HMS_RUNTIME_CONFIG__;
const id = () => webcrypto.randomUUID();
const context = { patient_id: id(), visit_id: id(), encounter_id: id(), measured_at: '2026-12-21T10:00:00.000Z' };
const readings = [
  { entry_type: 'pulse', value: '70', unit: 'bpm' },
  { entry_type: 'oxygen_saturation', value: '98', unit: '%' },
];
const entries = readings.map(reading => ({ ...context, ...reading }));

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn());
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: '/api/v2' };
  __resetV2ApiClientForTests();
  configureV2ApiClient({ getAccessToken: () => 'synthetic', getFacilityCode: () => 'HMS' });
  bindModeledNetworkGuard({
    transportScope: getV2ClientScopeKey(), authorityScope: 'scope',
    principal: { id: id(), facility_id: id(), active_profile: 'hospital' },
  }).update({ confirmed: true, decision: { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 } });
});
afterEach(() => {
  __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
  vi.unstubAllGlobals();
});

it('sends one generated request and validates returned readings independent of order', async () => {
  const round = id();
  const data = entries.map(entry => ({ ...entry, id: id(), observation_round_id: round })).reverse();
  fetch.mockResolvedValueOnce(Response.json({ data, meta: {} }));
  expect(await recordTriageVitals(entries)).toEqual([]);
  expect(fetch).toHaveBeenCalledOnce();
  const [url, request] = fetch.mock.calls[0];
  const { patient_id, ...common } = context;
  expect(String(url)).toMatch(new RegExp('/patients/' + patient_id + '/clinical/observation-rounds$'));
  expect(request.method).toBe('POST');
  expect(JSON.parse(request.body)).toEqual({ ...common, readings });
});

it('refuses to combine entries from different visits before sending', async () => {
  const mixed = [entries[0], { ...entries[1], visit_id: id() }];
  expect(await recordTriageVitals(mixed)).toEqual(['pulse', 'oxygen saturation']);
  expect(fetch).not.toHaveBeenCalled();
});
