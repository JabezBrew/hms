import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { bindModeledNetworkGuard } from '@/tests/networkClockModel';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Request } from '../client';
import { activateWriteUncertainty, getWriteUncertaintySnapshot, WRITE_UNCERTAINTY_KEY } from '../writeUncertainty';

const principal = { id: '70000000-0000-4000-8000-000000000001', facility_id: '70000000-0000-4000-8000-000000000002', active_profile: 'hospital' };
const write = {
  method: 'PATCH',
  path: '/api/v2/clinical/prescriptions/70000000-0000-4000-8000-000000000003/documentation',
  body: { client_request_id: '70000000-0000-4000-8000-000000000004', expected_snapshot_token: 'a'.repeat(64), instructions: 'Synthetic', reason: 'Synthetic' },
};
const nextWrite = { method: 'POST', path: '/api/v2/clinical/prescriptions', body: {} };
const blocked = { data: { error: { code: 'write_review_required' } } };
const originalConfig = window.__HMS_RUNTIME_CONFIG__;

beforeEach(() => {
  __resetV2ApiClientForTests();
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn());
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  configureV2ApiClient({ getAccessToken: () => 'synthetic', getFacilityCode: () => 'HMS' });
  const guard = bindModeledNetworkGuard({ transportScope: getV2ClientScopeKey(), authorityScope: 'synthetic', principal });
  guard.update({ confirmed: true, decision: { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 } });
  activateWriteUncertainty(principal);
});

afterEach(() => {
  __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = originalConfig;
  vi.unstubAllGlobals();
});

function rejection(code, modify = () => {}) {
  return (url, options) => {
    const id = new Headers(options.headers).get('x-request-id');
    const busy = code === 'admission_rejected';
    const message = busy ? 'The service is busy. Try again shortly.' : 'Access could not be verified at this time.';
    const headers = new Headers({ 'content-type': 'application/json', 'cache-control': busy ? 'private, no-store' : 'no-store', 'x-request-id': id });
    if (busy) headers.set('retry-after', '1');
    const reply = {
      status: 503, headers, url, redirected: false,
      body: JSON.stringify({ error: { code, message, details: {} }, request_id: id }),
    };
    modify(reply);
    const response = new Response(reply.body, { status: reply.status, headers });
    return Object.defineProperties(response, { url: { value: reply.url }, redirected: { value: reply.redirected } });
  };
}

it.each(['admission_rejected', 'access_check_unavailable'])('accepts only the current %s refusal without automatic replay', async code => {
  fetch.mockImplementationOnce(rejection(code));
  await expect(v2Request(write)).rejects.toMatchObject({ status: 503, data: { error: { code } } });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(getWriteUncertaintySnapshot().entries).toEqual([]);
  const id = fetch.mock.calls[0][1].headers['X-Request-ID'];
  expect(id).toMatch(/^[0-9a-f-]{36}$/);
  expect(id).not.toBe(write.body.client_request_id);
  fetch.mockImplementationOnce(rejection(code));
  await expect(v2Request(nextWrite)).rejects.toMatchObject({ status: 503 });
  expect(fetch.mock.calls[1][1].headers['X-Request-ID']).not.toBe(id);
  expect(getWriteUncertaintySnapshot().entries).toEqual([]);
});

it.each(['admission_rejected', 'access_check_unavailable'])('keeps the earlier unknown write when its manual retry receives %s', async code => {
  fetch.mockRejectedValueOnce(new TypeError('Synthetic connection loss'));
  await expect(v2Request(write)).rejects.toMatchObject({ status: 0 });
  const original = sessionStorage.getItem(WRITE_UNCERTAINTY_KEY);
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(1);
  fetch.mockImplementationOnce(rejection(code));
  await expect(v2Request(write)).rejects.toMatchObject({ status: 503 });
  expect(sessionStorage.getItem(WRITE_UNCERTAINTY_KEY)).toBe(original);
  await expect(v2Request(nextWrite)).rejects.toMatchObject(blocked);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([
  ['code alone', r => { r.body = '{"error":{"code":"admission_rejected"}}'; }],
  ['duplicate field', r => { r.body = r.body.replace('"code":', '"code":"write_unconfirmed","code":'); }],
  ['altered message', r => { r.body = r.body.replace('The service', 'A proxy'); }],
  ['unexpected details', r => { r.body = r.body.replace('{}', '{"unknown":true}'); }],
  ['malformed JSON', r => { r.body = '{'; }],
  ['upstream HTML', r => { r.headers.set('content-type', 'text/html'); r.body = '<html>Unavailable</html>'; }],
  ['mislabelled JSON', r => { r.headers.set('content-type', 'text/plain'); }],
  ['wrong status', r => { r.status = 502; }],
  ['missing header', r => { r.headers.delete('x-request-id'); }],
  ['mismatched header', r => { r.headers.set('x-request-id', webcrypto.randomUUID()); }],
  ['mismatched body', r => { r.body = r.body.replace(r.headers.get('x-request-id'), webcrypto.randomUUID()); }],
  ['wrong cache policy', r => { r.headers.set('cache-control', 'no-store'); }],
  ['wrong retry delay', r => { r.headers.set('retry-after', '2'); }],
  ['redirect', r => { r.redirected = true; }],
  ['different endpoint', r => { r.url += '/other'; }],
])('keeps an ambiguous 503 under review for %s', async (_, modify) => {
  fetch.mockImplementationOnce(rejection('admission_rejected', modify));
  await expect(v2Request(write)).rejects.toBeDefined();
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(1);
  await expect(v2Request(nextWrite)).rejects.toMatchObject(blocked);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('rejects a stale envelope even when its header and body agree', async () => {
  let saved;
  fetch.mockImplementationOnce((...args) => {
    const response = rejection('access_check_unavailable')(...args);
    saved = rejection('access_check_unavailable')(...args);
    return response;
  });
  await expect(v2Request(write)).rejects.toMatchObject({ status: 503 });
  fetch.mockResolvedValueOnce(saved);
  await expect(v2Request(write)).rejects.toMatchObject({ status: 503 });
  await expect(v2Request(nextWrite)).rejects.toMatchObject(blocked);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('does not rely on an ID supplied by a caller', async () => {
  fetch.mockImplementationOnce(rejection('access_check_unavailable'));
  await expect(v2Request({ ...write, headers: { 'x-request-id': webcrypto.randomUUID() } })).rejects.toMatchObject({ status: 503 });
  await expect(v2Request(nextWrite)).rejects.toMatchObject(blocked);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('can send an existing exact retry without requiring a new UUID for correlation', async () => {
  fetch.mockRejectedValueOnce(new TypeError('Synthetic connection loss'));
  await expect(v2Request(write)).rejects.toMatchObject({ status: 0 });
  // This retry already has the local recovery IDs created by the ledger.
  vi.stubGlobal('crypto', { subtle: webcrypto.subtle, getRandomValues: webcrypto.getRandomValues.bind(webcrypto) });
  fetch.mockResolvedValueOnce(new Response('{"data":{}}', { headers: { 'content-type': 'application/json' } }));
  await expect(v2Request(write)).resolves.toEqual({ data: {} });
  expect(fetch.mock.calls[1][1].headers).not.toHaveProperty('X-Request-ID');
  expect(getWriteUncertaintySnapshot().entries).toEqual([]);
});
