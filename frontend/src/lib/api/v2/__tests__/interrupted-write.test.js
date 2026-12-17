import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { bookClinicHandoff, getClinicHandoff, getOriginalClinicHandoff } from '@/features/triage/api/clinicHandoff';
import { clinicHandoffInputDigest } from '@/features/triage/api/clinicHandoffReceipt';
import { writeChallenge } from '@/tests/writeChallenge';
import { bindModeledNetworkGuard } from '@/tests/networkClockModel';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '../client';
import {
  acknowledgeWriteReview, activateWriteUncertainty, getWriteUncertaintySnapshot, resetWriteUncertaintyForTests,
  triageHandoffCommandRecoveryCandidate, WRITE_UNCERTAINTY_KEY,
} from '../writeUncertainty';

const runtime = window.__HMS_RUNTIME_CONFIG__;
const id = () => webcrypto.randomUUID();
const actor = { id: id(), facility_id: id(), active_profile: 'hospital' };
const entry = { id: id(), visit_id: id(), patient_id: id() };
const command = {
  client_request_id: id(), clinic_id: id(), service_id: id(), manual_booking_reason: 'Synthetic reason',
  starts_at: '2030-10-01T10:00:00Z', ends_at: '2030-10-01T10:30:00Z',
};
const result = { triage_id: entry.id, visit_id: entry.visit_id, appointment_id: id() };
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const save = (input = command) => bookClinicHandoff(entry, input);
const markers = () => getWriteUncertaintySnapshot().entries;
const unconfirmed = { status: 0, data: { error: { code: 'write_response_unconfirmed' } } };

function bind() {
  const transport = getV2ClientScopeKey();
  const guard = bindModeledNetworkGuard({ transportScope: transport, authorityScope: 'scope', principal: actor });
  guard.update({ confirmed: true, decision: { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 } });
  activateWriteUncertainty(actor, { authority: 'scope', transport });
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn());
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: '/api/v2' };
  __resetV2ApiClientForTests();
  configureV2ApiClient({ getAccessToken: () => 'synthetic', getFacilityCode: () => 'HMS' });
  bind();
});

afterEach(() => {
  __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
  vi.unstubAllGlobals();
});

it.each([
  ['connection loss', () => { throw new TypeError(command.manual_booking_reason); }],
  ['truncated JSON', () => new Response('{"data":', { headers: { 'content-type': 'application/json' } })],
  ['interrupted stream', () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('{"data":')); },
    pull(controller) { controller.error(new TypeError(command.manual_booking_reason)); },
  }), { headers: { 'content-type': 'application/json' } })],
  ['contradictory success', () => json({ data: result, error: { code: 'triage_handoff_write_unconfirmed' } })],
  ['duplicate challenge code', async (url, options) => {
    const valid = writeChallenge(url, options);
    const text = (await valid.text()).replace('"code":', '"code":"write_unconfirmed","code":');
    const response = new Response(text, { status: 401, headers: valid.headers });
    return Object.defineProperty(response, 'url', { value: valid.url });
  }],
  ['missing correlation header', (url, options) => {
    const response = writeChallenge(url, options);
    response.headers.delete('x-request-id');
    return response;
  }],
  ['different challenge origin', (_, options) => writeChallenge('https://other.invalid', options)],
  ['missing challenge ID', () => json({ error: { code: 'authentication_required' } }, 401)],
  ['uncorrelated challenge', () => json({ error: { code: 'unauthorized' } }, 401)],
  ['proxy challenge', () => new Response('Sign in', { status: 401 })],
  ['unconfirmed challenge', () => json({ error: { code: 'triage_handoff_write_unconfirmed' } }, 401)],
  ['stale challenge', () => json({ error: { code: 'authentication_required' }, request_id: id() }, 401)],
])('keeps %s under review without leaking transport details or initiating refresh', async (_, reply) => {
  fetch.mockImplementationOnce(reply);
  const failure = await save().catch(error => error);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(failure).toMatchObject(unconfirmed);
  expect(markers()).toHaveLength(1);
  const saved = sessionStorage.getItem(WRITE_UNCERTAINTY_KEY);
  for (const value of [command.manual_booking_reason, command.clinic_id, entry.id, entry.patient_id, actor.id]) {
    expect(saved).not.toContain(value);
    expect(failure.message).not.toContain(value);
    expect(JSON.stringify(failure)).not.toContain(value);
  }
  await expect(save({ ...command, client_request_id: id() })).rejects.toMatchObject({ data: { error: { code: 'write_review_required' } } });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('prevents the browser from redirecting the POST before the application can check its outcome', async () => {
  fetch.mockImplementationOnce(async (_, options) => {
    if (options.redirect === 'error') throw new TypeError('Redirect refused');
    return json({ data: result });
  });
  const outcome = await save().then(() => 'saved', failure => failure.data?.error?.code);
  expect(outcome).toBe('write_response_unconfirmed');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(markers()).toHaveLength(1);
});

it('preserves cancellation after dispatch while blocking another command', async () => {
  fetch.mockRejectedValueOnce(new DOMException('Aborted', 'AbortError'));
  await expect(save()).rejects.toMatchObject({ name: 'AbortError' });
  expect(markers()).toHaveLength(1);
  await expect(save({ ...command, client_request_id: id() })).rejects.toMatchObject({ status: 409 });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('allows the ordinary refresh path for an authenticated API challenge', async () => {
  fetch.mockImplementationOnce(writeChallenge).mockResolvedValueOnce(json({ error: { code: 'authentication_required' } }, 401));
  await expect(save()).rejects.toMatchObject({ status: 401 });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][0]).toMatch(/\/auth\/refresh$/);
  expect(markers()).toEqual([]);
});

it('retains an unconfirmed handoff conflict through reload until the original receipt is explicitly reviewed', async () => {
  const code = 'triage_handoff_write_unconfirmed';
  fetch.mockResolvedValueOnce(json({ error: { code } }, 409));
  await expect(save()).rejects.toMatchObject({ status: 409, data: { error: { code } } });
  expect(fetch).toHaveBeenCalledTimes(1);
  resetWriteUncertaintyForTests({ preserveStorage: true });
  bind();
  await vi.waitFor(() => expect(markers()).toHaveLength(1));
  const candidate = await triageHandoffCommandRecoveryCandidate(entry.id);
  expect(candidate.requestId).toBe(command.client_request_id);
  fetch.mockResolvedValueOnce(json({ data: result }));
  await getClinicHandoff(entry);
  await expect(acknowledgeWriteReview(candidate.entryId, actor)).rejects.toMatchObject({ status: 409 });
  fetch.mockResolvedValueOnce(json({ data: {
    ...result, patient_id: entry.patient_id, facility_id: actor.facility_id, recorded_by_user_id: actor.id,
    client_request_id: candidate.requestId, input_digest: await clinicHandoffInputDigest(command),
  } }));
  await getOriginalClinicHandoff(entry, actor, candidate.requestId);
  expect(markers()[0].reviewed).toBe(true);
  await acknowledgeWriteReview(candidate.entryId, actor);
  expect(markers()).toEqual([]);
  expect(fetch.mock.calls.map(([, options]) => options.method)).toEqual(['POST', 'GET', 'GET']);
});

it.each(['patient_id', 'visit_id', 'error'])('withholds recovery evidence when the original receipt contradicts %s', async field => {
  fetch.mockRejectedValueOnce(new TypeError('Lost response'));
  await expect(save()).rejects.toMatchObject(unconfirmed);
  const candidate = await triageHandoffCommandRecoveryCandidate(entry.id);
  const data = {
    ...result, patient_id: entry.patient_id, facility_id: actor.facility_id, recorded_by_user_id: actor.id,
    client_request_id: candidate.requestId, input_digest: await clinicHandoffInputDigest(command),
  };
  if (field !== 'error') data[field] = id();
  fetch.mockResolvedValueOnce(json(field === 'error' ? { data, error: { code: 'unconfirmed' } } : { data }));
  const read = await getOriginalClinicHandoff(entry, actor, candidate.requestId).then(() => 'accepted', () => 'refused');
  expect({ read, reviewed: markers()[0]?.reviewed }).toEqual({ read: 'refused', reviewed: false });
  await expect(acknowledgeWriteReview(candidate.entryId, actor)).rejects.toMatchObject({ status: 409 });
  expect(fetch.mock.calls.map(([, options]) => options.method)).toEqual(['POST', 'GET']);
});
