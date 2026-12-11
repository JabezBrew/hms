import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { configureV2ApiClient, __resetV2ApiClientForTests } from '@/lib/api/v2/client';
import { scheduledSeriesApi } from '../scheduledSeriesApi';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const date = (day, hour) => `2027-01-0${day}T${String(hour).padStart(2, '0')}:00:00Z`;
const payload = {
  client_request_id: id(1), patient_id: id(2), clinic_id: id(3), service_id: id(4),
  execute_at: date(1, 9), expires_at: date(1, 11),
  occurrences: [2, 3].map((day) => ({ session_id: id(day + 10), practitioner_user_id: day === 2 ? id(6) : null, starts_at: date(day, 9), ends_at: date(day, 10) })),
};
const receipt = {
  id: id(7), patient_id: payload.patient_id, clinic_id: payload.clinic_id, service_id: payload.service_id,
  execute_at: payload.execute_at, expires_at: payload.expires_at, occurrences: payload.occurrences,
  reviewed_at: date(1, 7), state: 'staged', failure_code: null, blocking_reason: null, booking_series_id: null,
};
const root = '/api/v2/scheduling/appointment-series';
const json = (value) => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
const originalFetch = globalThis.fetch;
const originalRuntime = window.__HMS_RUNTIME_CONFIG__;

beforeEach(() => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
  __resetV2ApiClientForTests();
  configureV2ApiClient({ getAccessToken: () => 'synthetic', getFacilityCode: () => 'HMS', canRefreshSession: () => false });
  globalThis.fetch = vi.fn();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  window.__HMS_RUNTIME_CONFIG__ = originalRuntime;
  __resetV2ApiClientForTests();
});

function lastRequest() {
  const [url, options] = globalThis.fetch.mock.calls.at(-1);
  return { url: new URL(url), method: options.method, body: options.body && JSON.parse(options.body), signal: options.signal };
}

it('uses the generated exact scheduling operation and refuses a different practitioner receipt', async () => {
  const signal = new AbortController().signal;
  globalThis.fetch.mockResolvedValueOnce(json({ data: receipt }));
  await expect(scheduledSeriesApi.schedule(payload, { signal })).resolves.toEqual(receipt);
  const request = lastRequest();
  expect(request.url.pathname).toBe(`${root}/schedules`);
  expect(request).toMatchObject({ method: 'POST', body: payload, signal });
  const wrongClinician = [{ ...receipt.occurrences[0], practitioner_user_id: null }, receipt.occurrences[1]];
  globalThis.fetch.mockResolvedValueOnce(json({ data: { ...receipt, occurrences: wrongClinician } }));
  await expect(scheduledSeriesApi.schedule(payload)).rejects.toMatchObject({ name: 'AppointmentSeriesUnconfirmedError' });
  expect(globalThis.fetch).toHaveBeenCalledTimes(2);
});

it('uses bounded actor-plan list and a bodyless exact-plan revoke', async () => {
  const signal = new AbortController().signal;
  globalThis.fetch.mockResolvedValueOnce(json({ data: [receipt], page: { has_next: true, next_cursor: 'next' } }));
  await scheduledSeriesApi.list(payload.patient_id, 'previous', { signal });
  const list = lastRequest();
  expect(list.url.pathname).toBe(`${root}/schedules`);
  expect(Object.fromEntries(list.url.searchParams)).toEqual({ patient_id: payload.patient_id, cursor: 'previous', limit: '10' });
  expect(list).toMatchObject({ method: 'GET', signal });
  globalThis.fetch.mockResolvedValueOnce(json({ data: { ...receipt, state: 'cancelled' } }));
  await expect(scheduledSeriesApi.revoke(receipt.id, { signal })).resolves.toMatchObject({ state: 'cancelled' });
  const revoke = lastRequest();
  expect(revoke.url.pathname).toBe(`${root}/schedules/${receipt.id}/revoke`);
  expect(revoke).toMatchObject({ method: 'POST', body: undefined, signal });
});

it('requires the exact next version in the facility setting write response', async () => {
  globalThis.fetch.mockResolvedValueOnce(json({ data: { version: 2, enabled: false, service_identity_id: null } }));
  await expect(scheduledSeriesApi.automation()).resolves.toMatchObject({ version: 2, enabled: false });
  expect(lastRequest().url.pathname).toBe(`${root}/automation`);
  const change = { expected_version: 2, enabled: true, service_identity_id: id(5) };
  globalThis.fetch.mockResolvedValueOnce(json({ data: { version: 3, enabled: true, service_identity_id: id(5) } }));
  await expect(scheduledSeriesApi.updateAutomation(change)).resolves.toMatchObject({ version: 3, enabled: true });
  expect(lastRequest()).toMatchObject({ method: 'PUT', body: change });
  globalThis.fetch.mockResolvedValueOnce(json({ data: { version: 4, enabled: true, service_identity_id: id(5) } }));
  await expect(scheduledSeriesApi.updateAutomation(change)).rejects.toBeInstanceOf(Error);
});
