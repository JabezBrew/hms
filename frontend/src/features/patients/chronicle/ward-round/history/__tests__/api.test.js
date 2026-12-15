// Actual generated client/session/recovery-read provenance with explicitly
// modeled network time. This is not native server authentication/clock evidence.
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { configureV2ApiClient, __resetV2ApiClientForTests, getV2ClientScopeKey, v2Api, v2Request } from '@/lib/api/v2/client';
import { bindModeledNetworkGuard } from '@/tests/networkClockModel';
import { activateWriteUncertainty, getWriteUncertaintySnapshot } from '@/lib/api/v2/writeUncertainty';
import { readWardRoundHistory, isHistoryObservationCurrent } from '../api';
import { wardRoundHistory } from '../model';
import { actorId, facilityId, historicalRound, json, patientId, roundId, ids } from './fixtures';

const originalFetch = globalThis.fetch, runtime = window.__HMS_RUNTIME_CONFIG__;
const principal = { id: actorId, facility_id: facilityId, active_profile: 'hospital', session_version: 1, permission_version: 1 };
let usable, binding, now;
beforeEach(async () => {
  vi.stubGlobal('crypto', webcrypto); __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
  now = 0; vi.spyOn(performance, 'now').mockImplementation(() => now); usable = true;
  configureV2ApiClient({ getAccessToken: () => 'synthetic-history-token', getFacilityCode: () => 'HMS', canRefreshSession: () => false, canUseSession: () => usable });
  const transport = getV2ClientScopeKey(), authority = 'synthetic-history-authority';
  binding = bindModeledNetworkGuard({ transportScope: transport, authorityScope: authority, principal, readOwnerValue: 'synthetic-history-owner' });
  binding.update({ confirmed: true, decision: { access_allowed: true, read_only: true, classification: 'onsite', policy_version: 1 } });
  activateWriteUncertainty(principal, { authority, transport });
  const initializing = getWriteUncertaintySnapshot();
  await vi.waitFor(() => expect(getWriteUncertaintySnapshot()).not.toBe(initializing));
  globalThis.fetch = vi.fn();
});
afterEach(() => { binding?.release(); __resetV2ApiClientForTests(); vi.restoreAllMocks(); vi.unstubAllGlobals(); globalThis.fetch = originalFetch; window.__HMS_RUNTIME_CONFIG__ = runtime; });

it.each([
  'postPatientChronicleWardRounds',
  'postPatientChronicleWardRoundDraft',
  'postPatientChronicleWardRoundCommit',
  'patchPatientChronicleWardRound',
  'postPatientChronicleWardRoundActions',
  'patchPatientChronicleWardRoundAction',
  'deletePatientChronicleWardRoundAction',
])('does not dispatch a stale generated mutation for %s', async operation => {
  const target = { patient_id: patientId, round_id: roundId, action_id: ids[7] };
  await expect(v2Api[operation](target, {})).rejects.toMatchObject({
    status: 409, data: { error: { code: 'ward_round_retired' } },
  });
  expect(fetch).not.toHaveBeenCalled();
});

it('uses the real generated exact GET and AbortSignal with no body or admission query', async () => {
  const signal = new AbortController().signal; fetch.mockResolvedValueOnce(json({ data: historicalRound() }));
  const detail = await readWardRoundHistory(patientId, roundId, { signal });
  const [url, options] = fetch.mock.calls[0];
  expect(new URL(url).pathname).toBe(`/api/v2/patients/${patientId}/chronicle/ward-rounds/${roundId}`);
  expect(new URL(url).search).toBe(''); expect(options.method).toBe('GET'); expect(options.body).toBeUndefined(); expect(options.signal).toBe(signal);
  expect(isHistoryObservationCurrent(detail)).toBe(true);
  expect(isHistoryObservationCurrent({ ...detail })).toBe(false);
  expect(isHistoryObservationCurrent(wardRoundHistory(historicalRound(), { patientId, roundId }))).toBe(false);
});
it('preserves a real current 403 and invalidates a previous published read', async () => {
  fetch.mockResolvedValueOnce(json({ data: historicalRound() })); const previous = await readWardRoundHistory(patientId, roundId);
  fetch.mockResolvedValueOnce(json({ error: { code: 'patient_access_denied', message: 'Synthetic refusal' } }, 403));
  await expect(readWardRoundHistory(patientId, roundId)).rejects.toMatchObject({ status: 403, data: { error: { code: 'patient_access_denied' } } });
  expect(isHistoryObservationCurrent(previous)).toBe(false); expect(fetch).toHaveBeenCalledTimes(2);
  fetch.mockResolvedValueOnce(json({ data: historicalRound() }));
  expect(isHistoryObservationCurrent(await readWardRoundHistory(patientId, roundId))).toBe(true);
  expect(isHistoryObservationCurrent(previous)).toBe(false);
});
it('does not revive an old read after the actual owner ledger releases and returns to the same actor', async () => {
  fetch.mockResolvedValueOnce(json({ data: historicalRound() })); const previous = await readWardRoundHistory(patientId, roundId);
  activateWriteUncertainty(null);
  activateWriteUncertainty(principal, { authority: 'synthetic-history-authority', transport: getV2ClientScopeKey() });
  const initializing = getWriteUncertaintySnapshot();
  await vi.waitFor(() => expect(getWriteUncertaintySnapshot()).not.toBe(initializing));
  expect(isHistoryObservationCurrent(previous)).toBe(false);
  fetch.mockResolvedValueOnce(json({ data: historicalRound() }));
  expect(isHistoryObservationCurrent(await readWardRoundHistory(patientId, roundId))).toBe(true);
  expect(isHistoryObservationCurrent(previous)).toBe(false);
});
it.each([{ patient_id: ids[6] }, { id: ids[6] }, { admission_case_id: 'bad' }, { status: 'draft' }])('rejects actual malformed or mismatched success %j', async changes => {
  fetch.mockResolvedValueOnce(json({ data: historicalRound(changes) }));
  await expect(readWardRoundHistory(patientId, roundId)).rejects.toThrow('could not be confirmed'); expect(fetch).toHaveBeenCalledTimes(1);
});
it('rejects an expired network observation and an unready session without publishing content', async () => {
  fetch.mockResolvedValueOnce(json({ data: historicalRound() })); const previous = await readWardRoundHistory(patientId, roundId);
  now = 600001; expect(isHistoryObservationCurrent(previous)).toBe(false);
  fetch.mockResolvedValueOnce(json({ data: historicalRound() })); await expect(readWardRoundHistory(patientId, roundId)).rejects.toBeDefined();
  usable = false; const before = fetch.mock.calls.length;
  await expect(readWardRoundHistory(patientId, roundId)).rejects.toMatchObject({ status: 403 }); expect(fetch).toHaveBeenCalledTimes(before);
});
it('preserves cancellation before and after dispatch and rejects late content', async () => {
  const controller = new AbortController(); controller.abort();
  await expect(readWardRoundHistory(patientId, roundId, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' }); expect(fetch).not.toHaveBeenCalled();
  const pending = new AbortController(); let resolve;
  fetch.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const result = readWardRoundHistory(patientId, roundId, { signal: pending.signal });
  await vi.waitFor(() => expect(resolve).toBeTypeOf('function')); pending.abort(); resolve(json({ data: historicalRound() }));
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
});
it('cannot acknowledge an uncertain command through this historical read', async () => {
  binding.update({ confirmed: true, decision: { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 } });
  fetch.mockRejectedValueOnce(new TypeError('Synthetic response loss'));
  await expect(v2Request({ method: 'POST', path: '/api/v2/nursing/fluid-observations', body: { patient_id: patientId, admission_case_id: ids[2], client_request_id: ids[7], intake_ml: 100 } })).rejects.toBeDefined();
  const before = getWriteUncertaintySnapshot().entries; expect(before).toHaveLength(1);
  fetch.mockResolvedValueOnce(json({ data: historicalRound() })); await readWardRoundHistory(patientId, roundId);
  expect(getWriteUncertaintySnapshot().entries.map(value => value.id)).toEqual(before.map(value => value.id));
});
