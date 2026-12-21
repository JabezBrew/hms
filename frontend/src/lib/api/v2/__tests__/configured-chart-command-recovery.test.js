import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bindModeledNetworkGuard } from '@/tests/networkClockModel';
import { chartApi } from '@/features/charts/configured/api';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Request } from '../client';
import {
  acknowledgeWriteReview,
  activateWriteUncertainty,
  assertExactWriteRecoveryReviewCurrent,
  configuredChartCommandRecoveryCandidate,
  getWriteUncertaintySnapshot,
  resetWriteUncertaintyForTests,
  WRITE_UNCERTAINTY_KEY,
} from '../writeUncertainty';

const [actor, facility, patient, assignment, templateId, requestId, other] = Array.from(
  { length: 7 }, (_, index) => '3049af01-0000-4000-8000-' + String(index + 1).padStart(12, '0'),
);
const principal = { id: actor, facility_id: facility, active_profile: 'hospital' };
const authority = 'synthetic-configured-chart-authority';
const runtime = window.__HMS_RUNTIME_CONFIG__;
const path = '/api/v2/patients/{patient_id}/clinical/configured-charts';
const time = '2026-12-10T08:15:00.123456Z';
const template = {
  id: templateId,
  version: 1,
  schema: { title: 'Synthetic recovery chart', fields: [
    { key: 'location', label: 'Site', rule: { kind: 'body_map' } },
    { key: 'annotation', label: 'Annotation', rule: { kind: 'text' } },
  ] },
};
const record = {
  client_request_id: requestId,
  assignment_version: 2,
  measured_at: '2026-12-10T10:15:00.123456+02:00',
  values: {
    annotation: { kind: 'text', value: 'Synthetic private annotation' },
    location: { kind: 'body_map', value: { surface: 'front', side: 'left', region: 'hand' } },
  },
};
const inputs = {
  assignment: { client_request_id: requestId, template_id: templateId, template_version: 1 },
  transition: { client_request_id: requestId, expected_version: 2, status: 'paused' },
  observation: record,
};
function original(kind) {
  const pinned = structuredClone(template);
  const assignmentId = kind === 'assignment' ? requestId : assignment;
  const reviewed_input = structuredClone(inputs[kind]);
  let result;
  if (kind === 'observation') {
    reviewed_input.measured_at = time;
    reviewed_input.values.location.value.marker_label = null;
    result = { id: requestId, assignment_id: assignmentId, measured_at: time, values: reviewed_input.values, critical_fields: [] };
  } else {
    result = {
      id: assignmentId, patient_id: patient, encounter_id: null, admission_id: null, template: pinned,
      version: kind === 'assignment' ? 1 : 3, status: kind === 'assignment' ? 'active' : 'paused',
      created_at: time,
    };
    if (kind === 'assignment') Object.assign(reviewed_input, { encounter_id: null, admission_id: null });
  }
  return {
    client_request_id: requestId, patient_id: patient, assignment_id: assignmentId,
    actor_user_id: actor, recorded_at: time, command: { kind, reviewed_input, result, template: pinned },
  };
}

function originalDiscontinuation(reason) {
  const receipt = original('transition');
  receipt.command.reviewed_input.status = 'discontinued';
  receipt.command.result.status = 'discontinued';
  if (reason !== undefined) {
    receipt.command.reviewed_input.discontinuation_reason = reason;
    receipt.command.result.discontinuation = { reason, changed_by: actor, changed_at: time };
  }
  return receipt;
}
const entries = () => getWriteUncertaintySnapshot().entries;
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'content-type': 'application/json' },
});
const submit = (kind, body = inputs[kind]) => v2Request({
  method: kind === 'transition' ? 'PATCH' : 'POST',
  path: path + (kind === 'assignment' ? '' : kind === 'transition' ? '/{id}' : '/{id}/observations'),
  pathParams: { patient_id: patient, id: assignment },
  body,
});
const read = (kind, requestedPatient = patient, signal) => v2Request({
  path: path + '/command-requests/{kind}/{request_id}',
  pathParams: { patient_id: requestedPatient, kind, request_id: requestId },
  signal,
});

function activate() {
  activateWriteUncertainty(principal, { authority, transport: getV2ClientScopeKey() });
}

beforeEach(() => {
  __resetV2ApiClientForTests();
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn());
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
  configureV2ApiClient({ getAccessToken: () => 'SYNTHETIC-CHART-COMMAND', getFacilityCode: () => 'QA', canRefreshSession: () => false });
  bindModeledNetworkGuard({
    transportScope: getV2ClientScopeKey(), authorityScope: authority, principal, readOwnerValue: "chart-test-owner",
  }).update({ confirmed: true, decision: { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 } });
  activate();
});

afterEach(() => {
  __resetV2ApiClientForTests();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

async function loseResponse(kind) {
  fetch.mockRejectedValueOnce(new TypeError('Synthetic response loss'));
  await expect(submit(kind)).rejects.toMatchObject({ status: 0 });
  await vi.waitFor(() => expect(entries()).toHaveLength(1));
}

it.each(['assignment', 'transition', 'observation'])('recovers the exact original %s after reload', async kind => {
  await loseResponse(kind);
  const stored = sessionStorage.getItem(WRITE_UNCERTAINTY_KEY);
  expect(stored).toContain(requestId);
  for (const privateValue of [patient, assignment, templateId, time, 'Synthetic private annotation', 'marker_label']) {
    expect(stored).not.toContain(privateValue);
  }
  resetWriteUncertaintyForTests({ preserveStorage: true });
  activate();
  await vi.waitFor(() => expect(entries()).toHaveLength(1));
  expect(await configuredChartCommandRecoveryCandidate(other)).toBeNull();
  const candidate = await configuredChartCommandRecoveryCandidate(patient);
  expect(candidate).toMatchObject({ requestId, entryId: entries()[0].id });
  expect(candidate.kinds).toContain(kind);

  const receipt = original(kind);
  fetch.mockResolvedValueOnce(json({ data: [receipt] }));
  await v2Request({ path, pathParams: { patient_id: patient } });
  expect(entries()[0].reviewed).toBe(false);
  for (const [candidateReceipt, candidateKind, candidatePatient] of [
    [{ ...receipt, actor_user_id: other }, kind, patient],
    [receipt, kind, other],
    [receipt, kind === 'assignment' ? 'transition' : 'assignment', patient],
    [{ ...receipt, assignment_id: other }, kind, patient],
  ]) {
    fetch.mockResolvedValueOnce(json({ data: candidateReceipt }));
    await read(candidateKind, candidatePatient);
    expect(entries()[0].reviewed).toBe(false);
  }

  await expect(acknowledgeWriteReview(candidate.entryId, principal)).rejects.toMatchObject({ status: 409 });
  fetch.mockResolvedValueOnce(json({ data: receipt }));
  const saved = await read(kind);
  expect(() => assertExactWriteRecoveryReviewCurrent({ ...saved }, candidate.entryId)).toThrow();
  expect(() => assertExactWriteRecoveryReviewCurrent(saved, candidate.entryId)).not.toThrow();
  await acknowledgeWriteReview(candidate.entryId, principal);
  expect(entries()).toHaveLength(0);
});

it('retains uncertainty when measured time differs at the microsecond or access is denied', async () => {
  await loseResponse('observation');
  const candidate = await configuredChartCommandRecoveryCandidate(patient);
  const receipt = original('observation');
  const changed = structuredClone(receipt);
  changed.command.reviewed_input.measured_at = time.replace('123456', '123457');
  changed.command.result.measured_at = changed.command.reviewed_input.measured_at;
  fetch.mockResolvedValueOnce(json({ data: changed }));
  await read('observation');
  expect(entries()[0].reviewed).toBe(false);

  fetch.mockResolvedValueOnce(json({ data: receipt }));
  const saved = await read('observation');
  expect(() => assertExactWriteRecoveryReviewCurrent(saved, candidate.entryId)).not.toThrow();
  fetch.mockResolvedValueOnce(json({ error: { code: 'configured_chart_access_denied' } }, 403));
  await expect(read('observation')).rejects.toMatchObject({ status: 403 });
  expect(() => assertExactWriteRecoveryReviewCurrent(saved, candidate.entryId)).toThrow();
  await expect(acknowledgeWriteReview(candidate.entryId, principal)).rejects.toMatchObject({ status: 409 });
});

it('requires the exact discontinuation reason in the direct response and independently reviewed original receipt', async () => {
  const reason = ' Synthetic clinical text\nSecond line  ';
  const receipt = originalDiscontinuation(reason);
  const result = receipt.command.result;
  const body = receipt.command.reviewed_input;
  fetch.mockResolvedValueOnce(json({ data: { ...result, discontinuation: undefined } }));
  await expect(chartApi.change(patient, assignment, body)).rejects.toMatchObject({ status: 0 });
  await vi.waitFor(() => expect(entries()).toHaveLength(1));
  expect(sessionStorage.getItem(WRITE_UNCERTAINTY_KEY)).not.toContain('Synthetic clinical text');
  const candidate = await configuredChartCommandRecoveryCandidate(patient);

  for (const mutate of [
    command => { command.result.discontinuation.reason = reason.trim(); },
    command => { command.result.discontinuation.changed_by = other; },
    command => { command.result.discontinuation.changed_at = time.replace('123456', '123457'); },
    command => {
      command.reviewed_input.discontinuation_reason = reason.trim();
      command.result.discontinuation.reason = reason.trim();
    },
  ]) {
    const wrong = structuredClone(receipt);
    mutate(wrong.command);
    fetch.mockResolvedValueOnce(json({ data: wrong }));
    const saved = await read('transition');
    expect(() => assertExactWriteRecoveryReviewCurrent(saved, candidate.entryId)).toThrow();
    expect(entries()[0].reviewed).toBe(false);
  }

  fetch.mockResolvedValueOnce(json({ data: receipt }));
  const saved = await read('transition');
  expect(() => assertExactWriteRecoveryReviewCurrent(saved, candidate.entryId)).not.toThrow();
  await acknowledgeWriteReview(candidate.entryId, principal);
  expect(entries()).toHaveLength(0);
});

it('confirms a direct discontinuation response and sends the reviewed text unchanged', async () => {
  const receipt = originalDiscontinuation('  Synthetic text\nSecond line 🩺  ');
  const { reviewed_input: input, result } = receipt.command;
  fetch.mockResolvedValueOnce(json({ data: result }));
  await expect(chartApi.change(patient, assignment, input)).resolves.toEqual(result);
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual(input);
  expect(entries()).toHaveLength(0);
});

it.each([undefined, null])('accepts a historical discontinuation receipt with no reason for an optional %s input', async absence => {
  const receipt = originalDiscontinuation();
  const body = { ...receipt.command.reviewed_input, discontinuation_reason: absence };
  fetch.mockRejectedValueOnce(new TypeError('Synthetic response loss'));
  await expect(chartApi.change(patient, assignment, body)).rejects.toMatchObject({ status: 0 });
  await vi.waitFor(() => expect(entries()).toHaveLength(1));
  const candidate = await configuredChartCommandRecoveryCandidate(patient);
  fetch.mockResolvedValueOnce(json({ data: receipt }));
  const saved = await read('transition');
  expect(() => assertExactWriteRecoveryReviewCurrent(saved, candidate.entryId)).not.toThrow();
});

it('confirms the raw legacy hash for a mix of omitted and explicit null body-map labels', async () => {
  const body = structuredClone(record);
  body.measured_at = '2026-12-10T08:15:00.123Z';
  body.values.second_site = {
    kind: 'body_map', value: { surface: 'back', side: 'center', region: 'chest', marker_label: null },
  };
  fetch.mockRejectedValueOnce(new TypeError('Synthetic legacy response loss'));
  await expect(submit('observation', body)).rejects.toMatchObject({ status: 0 });
  const stored = JSON.parse(sessionStorage.getItem(WRITE_UNCERTAINTY_KEY));
  delete stored.entries[0].receipt_fingerprint;
  sessionStorage.setItem(WRITE_UNCERTAINTY_KEY, JSON.stringify(stored));
  resetWriteUncertaintyForTests({ preserveStorage: true });
  activate();
  await vi.waitFor(() => expect(entries()).toHaveLength(1));

  const receipt = original('observation');
  const values = structuredClone(body.values);
  values.location.value.marker_label = null;
  receipt.command.template.schema.fields = [
    ...receipt.command.template.schema.fields, { key: 'second_site', label: 'Second site', rule: { kind: 'body_map' } },
  ];
  receipt.command.reviewed_input = { ...body, values };
  receipt.command.result.measured_at = body.measured_at;
  receipt.command.result.values = values;
  fetch.mockResolvedValueOnce(json({ data: receipt }));
  const saved = await read('observation');
  const candidate = await configuredChartCommandRecoveryCandidate(patient);
  expect(() => assertExactWriteRecoveryReviewCurrent(saved, candidate.entryId)).not.toThrow();
  await acknowledgeWriteReview(candidate.entryId, principal);
  expect(entries()).toHaveLength(0);
});

it('requires the precise reviewed number for observation receipt acknowledgment', async () => {
  const precision = 1801.4991239876542;
  const body = structuredClone(record);
  body.values.reading = { kind: 'number', value: precision };
  body.values.pair = { kind: 'paired', value: { left: precision, right: 3 } };
  fetch.mockRejectedValueOnce(new TypeError('Synthetic precision response loss'));
  await expect(submit('observation', body)).rejects.toMatchObject({ status: 0 });
  const candidate = await configuredChartCommandRecoveryCandidate(patient);
  const receipt = original('observation');
  receipt.command.template.schema.fields = [
    ...receipt.command.template.schema.fields,
    { key: 'reading', label: 'Reading', rule: { kind: 'numeric' } },
    { key: 'pair', label: 'Pair', rule: { kind: 'paired' } },
  ];
  receipt.command.reviewed_input.values.reading = body.values.reading;
  receipt.command.reviewed_input.values.pair = body.values.pair;
  const changed = structuredClone(receipt);
  changed.command.reviewed_input.values.reading.value = 1801.4991239876545;
  changed.command.reviewed_input.values.pair.value.left = 1801.4991239876545;
  fetch.mockResolvedValueOnce(json({ data: changed }));
  await read('observation');
  expect(entries()[0].reviewed).toBe(false);
  fetch.mockResolvedValueOnce(json({ data: receipt }));
  const saved = await read('observation');
  expect(() => assertExactWriteRecoveryReviewCurrent(saved, candidate.entryId)).not.toThrow();
  await acknowledgeWriteReview(candidate.entryId, principal);
  expect(entries()).toHaveLength(0);
});
