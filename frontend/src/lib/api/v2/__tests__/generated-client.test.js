import { webcrypto } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { readNursingRelease } from '@/features/discharge/api/nursingRelease';
import { listPatientConsent } from '@/features/patients/consent/api';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Api, v2ApiWithResponseValidation } from '../client';
import { bindModeledNetworkGuard } from '@/tests/networkClockModel';
import { getWriteUncertaintySnapshot } from '../writeUncertainty';
import { createGeneratedClient } from '../generated/client';
import { readFileSync } from 'node:fs';

afterEach(() => {
  vi.unstubAllGlobals();
  __resetV2ApiClientForTests();
});

it('dispatches every exported operation with its declared argument shape', () => {
  const { paths } = JSON.parse(readFileSync('../backend-rs/openapi/hms-v2.openapi.json', 'utf8'));
  const client = createGeneratedClient(request => request);
  const signal = new AbortController().signal;
  const options = { signal, headers: { Accept: 'application/json' }, query: { limit: 1 } };
  for (const [path, item] of Object.entries(paths)) {
    for (const [method, operation] of Object.entries(item)) {
      if (!['get', 'post', 'patch', 'put', 'delete'].includes(method)) continue;
      const args = [];
      const pathParams = path.includes('{') ? { id: 'example' } : undefined;
      const body = operation.requestBody ? { example: true } : undefined;
      if (pathParams) args.push(pathParams);
      if (body) args.push(body);
      const call = client[operation.operationId];
      expect(call(...args, options), operation.operationId).toEqual({
        method: method.toUpperCase(), path, pathParams, body, ...options,
      });
    }
  }
});

it('reads consent and rejects a nursing release for a different admission through the real client', async () => {
  const admissionId = '00000000-0000-4000-8000-000000000001';
  const other = '00000000-0000-4000-8000-000000000002';
  const signal = new AbortController().signal;
  const release = {
    admission_case_id: admissionId, discharge_case_id: other, ward_id: other, patient_id: other,
    discharge_status: 'requested', release_status: 'not_recorded', can_record: true,
    recorded_by_current_user: false, recorded_at: null, education: null, instructions: null,
  };
  const json = value => Response.json(value);
  const fetch = vi.fn()
    .mockResolvedValueOnce(json({ data: [], page: { has_next: false } }))
    .mockResolvedValueOnce(json({ data: release }))
    .mockResolvedValueOnce(json({ data: { ...release, admission_case_id: other } }));
  vi.stubGlobal('fetch', fetch);
  configureV2ApiClient({ getAccessToken: () => 'synthetic', getFacilityCode: () => 'TEST' });
  await expect(listPatientConsent(other, null, signal)).resolves.toEqual({ rows: [], nextCursor: null });
  await expect(readNursingRelease({ admissionId }, signal)).resolves.toEqual(release);
  await expect(readNursingRelease({ admissionId }, signal)).rejects.toMatchObject({ status: 0 });
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(fetch.mock.calls[0][0]).toContain('/chronicle/consents?limit=12');
  expect(fetch.mock.calls[1][0]).toContain('/nursing-release');
  for (const [, init] of fetch.mock.calls) expect(init.signal).toBe(signal);
});

it('rejects unknown and inherited operations before dispatch for both client modes', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  for (const api of [v2Api, v2ApiWithResponseValidation(() => {})]) {
    expect(await Promise.resolve(api)).toBe(api);
    await expect(api.unknownOperation()).rejects.toThrow('Unknown V2 API operation');
    await expect(api.constructor()).rejects.toThrow('Unknown V2 API operation');
  }
  expect(fetch).not.toHaveBeenCalled();
});

it.each([false, true])('does not transfer a handoff to another session during client load (return to first user %s)', async (returnToFirst) => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: {} })));
  const facility = webcrypto.randomUUID();
  const first = webcrypto.randomUUID();
  function bind(id) {
    configureV2ApiClient({ getAccessToken: () => id, getFacilityCode: () => 'TEST' });
    bindModeledNetworkGuard({
      transportScope: getV2ClientScopeKey(), authorityScope: id,
      principal: { id, facility_id: facility, active_profile: 'hospital' },
    }).update({ confirmed: true, decision: { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 } });
  }
  bind(first);
  // Each fresh adapter awaits the generated client, even with a warm chunk.
  const api = v2ApiWithResponseValidation(() => {});
  const pending = api.postTriageClinicHandoff({ id: webcrypto.randomUUID() }, { client_request_id: webcrypto.randomUUID() });
  bind(webcrypto.randomUUID());
  if (returnToFirst) bind(first);
  const outcome = await pending.then(() => 'saved', failure => failure.data?.error?.code);
  expect({ outcome, requests: fetch.mock.calls.length }).toEqual({ outcome: 'request_scope_changed', requests: 0 });
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});
