import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/client';
import {
  acknowledgeWriteReview, activateWriteUncertainty, getWriteUncertaintySnapshot,
  resetWriteUncertaintyForTests, subscribeWriteUncertainty, WRITE_UNCERTAINTY_KEY,
} from '@/lib/api/v2/writeUncertainty';
import { bindModeledNetworkGuard } from '@/tests/networkClockModel';
import { getV2MedicationAdministrationPage, getV2MedicationAdministrations, recordV2MedicationOutcome } from '../nursingQueriesV2Bridge';

const ids = Array.from({ length: 6 }, (_, index) => `33333333-3333-4333-8333-${String(index + 1).padStart(12, '0')}`);
const [actor, facility, dose, patient, admission, other] = ids;
const principal = { id: actor, facility_id: facility, active_profile: 'hospital' };
const decision = { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 };
const result = {
  id: dose, patient_id: patient, admission_case_id: admission,
  scheduled_at: '2026-10-16T03:00:00Z', status: 'held', prescription_held: false, administered_at: null,
  reason_not_given: 'Synthetic reason', administration_notes: 'Synthetic observation',
  outcome_recorded_at: '2026-10-16T04:00:00.123456Z', outcome_recorded_by_user_id: actor,
};
const submit = () => recordV2MedicationOutcome(dose, {
  patient_id: patient, admission_case_id: admission, status: 'held',
  reason_not_given: ' Synthetic reason ', administration_notes: ' Synthetic observation ',
});
const response = (data) => new Response(JSON.stringify({ data, page: { has_next: false, next_cursor: null } }), {
  status: 200, headers: { 'content-type': 'application/json' },
});
const runtime = window.__HMS_RUNTIME_CONFIG__;
function bind(authorityScope = 'synthetic-mar-authority') {
  const transportScope = getV2ClientScopeKey();
  const guard = bindModeledNetworkGuard({ transportScope, authorityScope, principal });
  guard.update({ confirmed: true, decision });
  activateWriteUncertainty(principal, { authority: authorityScope, transport: transportScope });
}
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn());
  __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
  configureV2ApiClient({ getAccessToken: () => 'synthetic-access', getFacilityCode: () => 'HMS' });
  bind();
});
afterEach(() => {
  __resetV2ApiClientForTests();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

it('accepts a matching outcome with trimmed text and server time, keeping context out of the command', async () => {
  fetch.mockResolvedValueOnce(response(result));
  await expect(submit()).resolves.toMatchObject(result);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(Object.keys(JSON.parse(fetch.mock.calls[0][1].body)).sort()).toEqual([
    'administration_notes', 'reason_not_given', 'status', 'witness_user_id',
  ]);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});

it.each([
  ['id', other],
  ['status', 'missed'],
  ['patient_id', other],
  ['admission_case_id', other],
  ['reason_not_given', 'Different reason'],
  ['administration_notes', null],
  ['prescription_held', true],
  ['administered_at', result.outcome_recorded_at],
  ['outcome_recorded_at', null],
  ['outcome_recorded_by_user_id', other],
])('never releases the pending dose when %s contradicts the reviewed decision', async (field, value) => {
  let dispatched = false;
  let released = false;
  const stop = subscribeWriteUncertainty(() => {
    if (dispatched && !JSON.parse(sessionStorage.getItem(WRITE_UNCERTAINTY_KEY)).entries.length) released = true;
  });
  fetch.mockImplementationOnce(async () => {
    dispatched = true;
    return response({ ...result, [field]: value });
  });
  try {
    await expect(submit()).rejects.toMatchObject({ name: 'MedicationOutcomeUnconfirmedError' });
    expect(released).toBe(false);
    expect(getWriteUncertaintySnapshot().entries).toMatchObject([{ reviewed: false }]);
    await expect(submit()).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally { stop(); }
});

it('keeps the original dose blocked across reload until a related read and explicit review', async () => {
  fetch.mockRejectedValueOnce(new TypeError('Synthetic lost response'));
  await expect(submit()).rejects.toMatchObject({ name: 'MedicationOutcomeUnconfirmedError' });
  const stored = sessionStorage.getItem(WRITE_UNCERTAINTY_KEY);
  for (const value of [...ids, result.reason_not_given, result.administration_notes, 'synthetic-access']) {
    expect(stored.includes(value)).toBe(false);
  }
  resetWriteUncertaintyForTests({ preserveStorage: true });
  bind();
  await expect(submit()).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(1);
  const read = () => getV2MedicationAdministrationPage({ patient, admission });
  fetch.mockResolvedValueOnce(response([{ ...result, id: other }]));
  await read();
  expect(getWriteUncertaintySnapshot().entries).toMatchObject([{ reviewed: false }]);
  fetch.mockResolvedValueOnce(response([result]));
  await read();
  const [entry] = getWriteUncertaintySnapshot().entries;
  expect(entry.reviewed).toBe(true);
  await expect(submit()).rejects.toThrow();
  expect(fetch.mock.calls.filter(([, request]) => request.method === 'POST')).toHaveLength(1);
  await acknowledgeWriteReview(entry.id, principal);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});

it('withholds a late response across an authority change and return to the same actor', async () => {
  fetch.mockImplementationOnce(async () => {
    bind('different-authority');
    bind();
    return response(result);
  });
  await expect(submit()).rejects.toMatchObject({ name: 'MedicationOutcomeUnconfirmedError' });
  await vi.waitFor(() => expect(getWriteUncertaintySnapshot().entries).toMatchObject([{ reviewed: false }]));
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('does not count an unreadable page as review of a lost dose response', async () => {
  fetch.mockRejectedValueOnce(new TypeError('Synthetic response loss'));
  await expect(submit()).rejects.toMatchObject({ name: 'MedicationOutcomeUnconfirmedError' });
  fetch.mockResolvedValueOnce(new Response(JSON.stringify({ data: [result], page: { has_next: true } }), {
    headers: { 'content-type': 'application/json' },
  }));
  await expect(getV2MedicationAdministrationPage({ patient, admission })).rejects.toThrow('pagination');
  const [entry] = getWriteUncertaintySnapshot().entries;
  expect(entry.reviewed).toBe(false);
  await expect(acknowledgeWriteReview(entry.id, principal)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('retains uncertainty after a 503 without transport proof of rejection', async () => {
  fetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: 'admission_rejected' } }), {
    status: 503, headers: { 'content-type': 'application/json' },
  }));
  await expect(submit()).rejects.toMatchObject({ name: 'MedicationOutcomeUnconfirmedError' });
  expect(getWriteUncertaintySnapshot().entries).toMatchObject([{ reviewed: false }]);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('keeps a proven pre-handler refusal out of the recovery ledger without replay', async () => {
  fetch.mockImplementationOnce(async (url, { headers }) => {
    const id = new Headers(headers).get('x-request-id');
    const error = { code: 'admission_rejected', message: 'The service is busy. Try again shortly.', details: {} };
    const reply = new Response(JSON.stringify({ error, request_id: id }), {
      status: 503,
      headers: { 'content-type': 'application/json', 'x-request-id': id, 'cache-control': 'private, no-store', 'retry-after': '1' },
    });
    return Object.defineProperty(reply, 'url', { value: url });
  });
  await expect(submit()).rejects.toThrow();
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
  expect(fetch).toHaveBeenCalledTimes(1);
});

async function interrupt() {
  fetch.mockRejectedValueOnce(new TypeError('Synthetic lost response'));
  await expect(submit()).rejects.toMatchObject({ name: 'MedicationOutcomeUnconfirmedError' });
}

it.each(['patient_id', 'admission_case_id'])('withholds review for a matching dose hidden by %s', async (field) => {
  await interrupt();
  fetch.mockResolvedValueOnce(response([{ ...result, [field]: other }, { ...result, id: other }]));
  const page = await getV2MedicationAdministrationPage({ patient, admission });
  expect(page.results).toMatchObject([{ id: other }]);
  const [entry] = getWriteUncertaintySnapshot().entries;
  expect(entry.reviewed).toBe(false);
  await expect(acknowledgeWriteReview(entry.id, principal)).rejects.toThrow();
});

it('allows explicit review of the last visible dose even after 100 unrelated references', async () => {
  await interrupt();
  const rows = Array.from({ length: 99 }, () => ({
    ...result, id: crypto.randomUUID(), prescription_id: crypto.randomUUID(), medication_course_id: crypto.randomUUID(),
  }));
  fetch.mockResolvedValueOnce(response([...rows, result]));
  const page = await getV2MedicationAdministrationPage({ patient, admission, limit: 100 });
  expect(page.results.at(-1).id).toBe(dose);
  const [entry] = getWriteUncertaintySnapshot().entries;
  expect(entry.reviewed).toBe(true);
  await acknowledgeWriteReview(entry.id, principal);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('rejects contradictory medication pages before allowing review', async () => {
  await interrupt();
  fetch.mockResolvedValueOnce(new Response(JSON.stringify({ data: [result], error: {}, page: { has_next: false } }), {
    headers: { 'content-type': 'application/json' },
  }));
  await expect(getV2MedicationAdministrationPage({ patient, admission })).rejects.toThrow();
  expect(getWriteUncertaintySnapshot().entries).toMatchObject([{ reviewed: false }]);
});

it.each([true, false])('waits for the complete medication window before review (later page failure %s)', async (failed) => {
  await interrupt();
  fetch.mockResolvedValueOnce(new Response(JSON.stringify({ data: [result], page: { has_next: true, next_cursor: 'next' } }), {
    headers: { 'content-type': 'application/json' },
  }));
  let eligibleDuringPaging;
  fetch.mockImplementationOnce(async () => {
    eligibleDuringPaging = getWriteUncertaintySnapshot().entries[0].reviewed;
    if (failed) throw new TypeError('Synthetic page failure');
    return response([{ ...result, id: other }]);
  });
  const read = getV2MedicationAdministrations({ patient, admission });
  if (failed) await expect(read).rejects.toThrow();
  else await expect(read).resolves.toHaveLength(2);
  expect(eligibleDuringPaging).toBe(false);
  expect(getWriteUncertaintySnapshot().entries).toMatchObject([{ reviewed: !failed }]);
});
