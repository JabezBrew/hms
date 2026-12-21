import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bindModeledNetworkGuard } from '@/tests/networkClockModel';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Request } from '../client';
import { classifyWriteScope } from '../writeScopeRouter';
import {
  acknowledgeWriteReview, activateWriteUncertainty, appointmentScheduleRecoveryCandidate,
  assertExactWriteRecoveryReviewCurrent, getWriteUncertaintySnapshot, resetWriteUncertaintyForTests, WRITE_UNCERTAINTY_KEY,
} from '../writeUncertainty';

const [actor, facility, patient, clinic, service, session, schedule, requestId] = Array.from(
  { length: 8 }, (_, index) => `72150000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
);
const principal = { id: actor, facility_id: facility, active_profile: 'hospital' };
const authority = 'synthetic-appointment-automation-authority';
const seriesPath = '/api/v2/scheduling/appointment-series';
const automationPath = `${seriesPath}/automation`;
const schedulesPath = `${seriesPath}/schedules`;
const runtime = window.__HMS_RUNTIME_CONFIG__;
const scheduleInput = {
  client_request_id: requestId, patient_id: patient, clinic_id: clinic, service_id: service,
  execute_at: '2026-12-11T08:00:00Z', expires_at: '2026-12-11T10:00:00Z',
  occurrences: [{
    session_id: session, practitioner_user_id: null,
    starts_at: '2026-12-14T08:00:00Z', ends_at: '2026-12-14T08:30:00Z',
  }, {
    session_id: session, practitioner_user_id: null,
    starts_at: '2026-12-14T08:30:00Z', ends_at: '2026-12-14T09:00:00Z',
  }],
};
const scheduledRow = {
  id: schedule, patient_id: patient, clinic_id: clinic, service_id: service,
  execute_at: scheduleInput.execute_at, expires_at: scheduleInput.expires_at,
  occurrences: scheduleInput.occurrences, state: 'staged', reviewed_at: '2026-12-11T07:00:00Z',
  booking_series_id: null, blocking_reason: null, failure_code: null,
};
const exactReceipt = { client_request_id: requestId, facility_id: facility, recorded_by_user_id: actor, schedule: scheduledRow };
const receiptRequest = { path: `${schedulesPath}/requests/{client_request_id}`, pathParams: { client_request_id: requestId }, query: { patient_id: patient } };
const json = data => new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });
const entries = () => getWriteUncertaintySnapshot().entries;

beforeEach(() => {
  __resetV2ApiClientForTests();
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn());
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
  configureV2ApiClient({ getAccessToken: () => 'SYNTHETIC-APPOINTMENT-AUTOMATION', getFacilityCode: () => 'QA', canRefreshSession: () => false });
  const transport = getV2ClientScopeKey();
  bindModeledNetworkGuard({ transportScope: transport, authorityScope: authority, principal }).update({
    confirmed: true, decision: { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 },
  });
  activateWriteUncertainty(principal, { authority, transport });
});

afterEach(() => {
  __resetV2ApiClientForTests();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

async function loseResponse(command) {
  fetch.mockRejectedValueOnce(new TypeError('Synthetic response loss'));
  await expect(v2Request(command)).rejects.toMatchObject({ status: 0 });
  await vi.waitFor(() => expect(entries()).toHaveLength(1));
}

it('keeps scheduled creation unresolved until an exact same-UUID POST retry succeeds', async () => {
  const create = { method: 'POST', path: schedulesPath, body: scheduleInput };
  await loseResponse(create);
  const marker = sessionStorage.getItem(WRITE_UNCERTAINTY_KEY);
  expect(marker).toContain(requestId);
  for (const value of [patient, clinic, service, session, scheduleInput.execute_at]) {
    expect(marker).not.toContain(value);
  }

  fetch.mockResolvedValueOnce(json([scheduledRow]));
  await v2Request({ path: schedulesPath, query: { patient_id: patient } });
  fetch.mockResolvedValueOnce(json({ id: schedule, patient_id: patient }));
  await v2Request({ path: `${seriesPath}/{id}`, pathParams: { id: schedule } });
  expect(entries()[0].reviewed).toBe(false);

  const changed = { ...scheduleInput, occurrences: scheduleInput.occurrences.slice().reverse() };
  await expect(v2Request({ ...create, body: changed })).rejects.toMatchObject({ data: { error: { code: 'write_review_required' } } });
  await expect(v2Request({
    ...create, body: { ...scheduleInput, client_request_id: '72150000-0000-4000-8000-000000000099' },
  })).rejects.toMatchObject({ data: { error: { code: 'write_review_required' } } });
  expect(fetch).toHaveBeenCalledTimes(3);

  fetch.mockResolvedValueOnce(json(scheduledRow));
  await expect(v2Request(create)).resolves.toEqual({ data: scheduledRow });
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(entries()).toHaveLength(0);
});

it.each(['current', 'existing browser marker'])('recovers the exact staged plan after reload using a %s', async kind => {
  const browserInput = { ...scheduleInput, execute_at: '2026-12-11T08:00:00.000Z', expires_at: '2026-12-11T10:00:00.000Z' };
  await loseResponse({ method: 'POST', path: schedulesPath, body: browserInput });
  if (kind === 'existing browser marker') {
    const marker = JSON.parse(sessionStorage.getItem(WRITE_UNCERTAINTY_KEY));
    delete marker.entries[0].receipt_fingerprint;
    sessionStorage.setItem(WRITE_UNCERTAINTY_KEY, JSON.stringify(marker));
  }
  resetWriteUncertaintyForTests({ preserveStorage: true });
  activateWriteUncertainty(principal, { authority, transport: getV2ClientScopeKey() });
  await vi.waitFor(() => expect(entries()).toHaveLength(1));
  const candidate = await appointmentScheduleRecoveryCandidate(patient);
  expect(candidate).toEqual({ requestId, entryId: entries()[0].id });
  expect(await appointmentScheduleRecoveryCandidate(clinic)).toBeNull();

  fetch.mockResolvedValueOnce(json({ ...exactReceipt, schedule: { ...scheduledRow, state: 'cancelled' } }));
  const response = await v2Request(receiptRequest);
  assertExactWriteRecoveryReviewCurrent(response, candidate.entryId);
  expect(entries()).toHaveLength(1);
  expect(entries()[0].reviewed).toBe(true);
  expect(fetch.mock.calls.map(([, options]) => options.method)).toEqual(['POST', 'GET']);
  for (const value of [patient, clinic, service, session, scheduleInput.execute_at]) {
    expect(sessionStorage.getItem(WRITE_UNCERTAINTY_KEY)).not.toContain(value);
  }
  await acknowledgeWriteReview(candidate.entryId, principal);
  expect(entries()).toHaveLength(0);
});

it('does not round a stored plan to match an older browser marker', async () => {
  const browserInput = { ...scheduleInput, execute_at: '2026-12-11T08:00:00.000Z', expires_at: '2026-12-11T10:00:00.000Z' };
  await loseResponse({ method: 'POST', path: schedulesPath, body: browserInput });
  const marker = JSON.parse(sessionStorage.getItem(WRITE_UNCERTAINTY_KEY));
  delete marker.entries[0].receipt_fingerprint;
  sessionStorage.setItem(WRITE_UNCERTAINTY_KEY, JSON.stringify(marker));
  resetWriteUncertaintyForTests({ preserveStorage: true });
  activateWriteUncertainty(principal, { authority, transport: getV2ClientScopeKey() });
  await vi.waitFor(() => expect(entries()).toHaveLength(1));
  fetch.mockResolvedValueOnce(json({ ...exactReceipt, schedule: { ...scheduledRow, execute_at: '2026-12-11T08:00:00.000001Z' } }));
  const response = await v2Request(receiptRequest);
  expect(() => assertExactWriteRecoveryReviewCurrent(response, entries()[0].id)).toThrow();
  expect(entries()[0].reviewed).toBe(false);
});

it.each([
  ['wrong reviewer', { ...exactReceipt, recorded_by_user_id: session }],
  ['wrong facility', { ...exactReceipt, facility_id: session }],
  ['wrong request UUID', { ...exactReceipt, client_request_id: session }],
  ['wrong patient', { ...exactReceipt, schedule: { ...scheduledRow, patient_id: session } }],
  ['different time', { ...exactReceipt, schedule: { ...scheduledRow, execute_at: '2026-12-11T08:00:00.000001Z' } }],
  ['different clinician', { ...exactReceipt, schedule: { ...scheduledRow, occurrences: [{ ...scheduledRow.occurrences[0], practitioner_user_id: session }, scheduledRow.occurrences[1]] } }],
])('never releases the original marker for a receipt with %s', async (_case, receipt) => {
  await loseResponse({ method: 'POST', path: schedulesPath, body: scheduleInput });
  fetch.mockResolvedValueOnce(json(receipt));
  const response = await v2Request(receiptRequest);
  expect(() => assertExactWriteRecoveryReviewCurrent(response, entries()[0].id)).toThrow();
  expect(entries()[0].reviewed).toBe(false);
});

it('keeps an exact missing receipt unresolved', async () => {
  await loseResponse({ method: 'POST', path: schedulesPath, body: scheduleInput });
  fetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'appointment_series_schedule_not_found' } }), { status: 404, headers: { 'content-type': 'application/json' } }));
  await expect(v2Request(receiptRequest)).rejects.toMatchObject({ status: 404 });
  expect(entries()[0].reviewed).toBe(false);
});

it.each([
  ['configuration', { method: 'PUT', path: automationPath, body: { expected_version: 1, enabled: true, service_identity_id: service } }, { path: automationPath }, { version: 2, enabled: true, service_identity_id: service }],
  ['revocation', { method: 'POST', path: `${schedulesPath}/{id}/revoke`, pathParams: { id: schedule } }, { path: schedulesPath, query: { patient_id: patient } }, [{ ...scheduledRow, state: 'cancelled' }]],
])('preserves uncertainty from an unkeyed %s write after a matching current read', async (_kind, command, read, data) => {
  await loseResponse(command);
  fetch.mockResolvedValueOnce(json(data));
  await v2Request(read);
  fetch.mockResolvedValueOnce(json({ id: schedule, patient_id: patient }));
  await v2Request({ path: `${seriesPath}/{id}`, pathParams: { id: schedule } });
  expect(entries()[0].reviewed).toBe(false);
  await expect(v2Request(command)).rejects.toMatchObject({ data: { error: { code: 'write_review_required' } } });
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('keeps the legacy series recovery path separate from scheduled records', async () => {
  await loseResponse({
    method: 'POST', path: seriesPath,
    body: { client_request_id: requestId, patient_id: patient, clinic_id: clinic, service_id: service, occurrences: scheduleInput.occurrences },
  });
  fetch.mockResolvedValueOnce(json([scheduledRow]));
  await v2Request({ path: schedulesPath, query: { patient_id: patient } });
  expect(entries()[0].reviewed).toBe(false);
  fetch.mockResolvedValueOnce(json({ id: schedule, patient_id: patient }));
  await v2Request({ path: `${seriesPath}/requests/{client_request_id}`, pathParams: { client_request_id: requestId } });
  expect(entries()[0].reviewed).toBe(true);
});

it('limits scheduled write rules to the exact routes', async () => {
  for (const resolvedPath of [seriesPath, `${schedulesPath}/extra`, `${schedulesPath}/invalid/revoke`, `${automationPath}/extra`]) {
    expect(await classifyWriteScope({ method: 'POST', resolvedPath })).toBeNull();
  }
  expect(await classifyWriteScope({ method: 'POST', resolvedPath: `${schedulesPath}/${schedule}/revoke` })).toMatchObject({ family: schedulesPath, excludeRead: true, retryTemplate: undefined });
});
