import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { omniSearchApi } from '@/shared/api/omniSearch';
import { invalidateServerClockReads, setActiveTokenClock } from '@/shared/lib/serverClock';
import { bindModeledNetworkGuard } from '@/tests/networkClockModel';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Request } from '../client';
import { activateWriteUncertainty, getWriteUncertaintySnapshot } from '../writeUncertainty';

const runtime = window.__HMS_RUNTIME_CONFIG__;
const principal = { id: webcrypto.randomUUID(), facility_id: webcrypto.randomUUID(), active_profile: 'hospital' };
const decision = { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 };
let controller, binding, sessionRemaining;

function bind(token = 'synthetic') {
  configureV2ApiClient({ getAccessToken: () => token, getFacilityCode: () => 'HMS' });
  setActiveTokenClock(token, { sessionRemaining: () => sessionRemaining });
  binding = bindModeledNetworkGuard({
    transportScope: getV2ClientScopeKey(), authorityScope: 'synthetic', principal, readOwnerValue: 'owner',
  });
  binding.update({ confirmed: true, decision });
}

beforeEach(() => {
  __resetV2ApiClientForTests();
  vi.useFakeTimers();
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn(refused));
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  controller = new AbortController();
  sessionRemaining = 60_000;
  bind();
});

afterEach(() => {
  __resetV2ApiClientForTests();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

function refused(url, options, variant) {
  const id = new Headers(options.headers).get('x-request-id') || webcrypto.randomUUID();
  const busy = variant !== 'access unavailable';
  const error = busy
    ? { code: 'admission_rejected', message: 'The service is busy. Try again shortly.', details: {} }
    : { code: 'access_check_unavailable', message: 'Access could not be verified at this time.', details: {} };
  const headers = new Headers({
    'content-type': 'application/json',
    'cache-control': busy ? 'private, no-store' : 'no-store',
    'x-request-id': variant === 'mismatched ID' ? webcrypto.randomUUID() : id,
  });
  if (busy) headers.set('retry-after', variant === 'wrong delay' ? '2' : '1');
  const text = JSON.stringify({ error, request_id: id });
  const body = variant === 'duplicate code' ? text.replace('"code":', '"code":"other","code":') : text;
  return Object.defineProperty(new Response(body, { status: 503, headers }), 'url', { value: url });
}

const success = () => Response.json({ data: { groups: {}, took_ms: 7 } });
const unauthorized = () => Response.json({ error: { code: 'unauthorized' } }, { status: 401 });
const search = (overrides = {}) => v2Request({
  path: '/api/v2/search/omni', method: 'POST', signal: controller.signal,
  body: { q: 'synthetic', types: [], limit: 8 }, ...overrides,
});

it('waits for Retry-After and recovers one real OmniSearch operation in under two seconds', async () => {
  fetch.mockImplementationOnce(refused).mockImplementationOnce(success);
  const result = omniSearchApi.search({ q: 'synthetic', signal: controller.signal }).catch(error => error);
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(999);
  expect(fetch).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(await result).toMatchObject({ took_ms: 7 });
  const [[url, first], [nextUrl, second]] = fetch.mock.calls;
  const firstId = new Headers(first.headers).get('x-request-id');
  const secondId = new Headers(second.headers).get('x-request-id');
  expect(firstId).toMatch(/^[0-9a-f-]{36}$/);
  expect(secondId).toMatch(/^[0-9a-f-]{36}$/);
  expect(firstId === secondId).toBe(false);
  expect(nextUrl === url && !url.includes('?')).toBe(true);
  expect(second.method).toBe('POST');
  expect(second.redirect).toBe('error');
  expect(second.signal).toBe(controller.signal);
  expect(second.body === first.body).toBe(true);
});

it('retries the original serialized input only once under persistent overload', async () => {
  const body = { q: 'synthetic', types: ['wards'], limit: 8 };
  const result = search({ body }).catch(error => error);
  await vi.dynamicImportSettled();
  body.types.push('visits');
  await vi.advanceTimersByTimeAsync(5000);
  expect(await result).toMatchObject({ status: 503, data: { error: { code: 'admission_rejected' } } });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][1].body === fetch.mock.calls[0][1].body).toBe(true);
});

it.each(['503 then 401', '401 then 503'])('shares one retry budget across %s', async order => {
  if (order.startsWith('503')) fetch.mockImplementationOnce(refused).mockImplementationOnce(unauthorized);
  else fetch.mockImplementationOnce(() => {
    // A concurrent refresh already rotated the bearer for this authority.
    bind('rotated');
    return unauthorized();
  });
  const result = search().catch(error => error);
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(5000);
  expect(await result).toMatchObject({ status: order.startsWith('503') ? 401 : 503 });
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('cancels the backoff immediately without dispatching stale input', async () => {
  const result = search().catch(error => error);
  await vi.dynamicImportSettled();
  controller.abort();
  expect(await result).toMatchObject({ name: 'AbortError' });
  await vi.advanceTimersByTimeAsync(2000);
  expect(fetch).toHaveBeenCalledTimes(1);
});

const invalidate = [
  ['owner changed and restored', () => { binding.observeReadOwner('other'); binding.observeReadOwner('owner'); }],
  ['transport changed', () => bind('rotated')],
  ['session expired', () => { sessionRemaining = 0; }],
  ['network unconfirmed', () => binding.update({ confirmed: false, decision: null })],
  ['observation invalidated', () => invalidateServerClockReads()],
  ['API base changed', () => { window.__HMS_RUNTIME_CONFIG__.v2ApiBaseUrl = '/changed'; }],
  ['CSRF value changed', () => vi.spyOn(document, 'cookie', 'get').mockReturnValue('hms_v2_csrf=rotated')],
];

it.each(invalidate)('does not redispatch after %s during the delay', async (_, change) => {
  const result = search().catch(error => error);
  await vi.dynamicImportSettled();
  change();
  await vi.advanceTimersByTimeAsync(2000);
  expect(await result).toMatchObject({ name: 'AbortError' });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each(invalidate)('discards a successful retry after %s in flight', async (_, change) => {
  let deliver;
  fetch.mockImplementationOnce(refused).mockImplementationOnce(() => new Promise(resolve => { deliver = resolve; }));
  const result = search().catch(error => error);
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(2000);
  expect(fetch).toHaveBeenCalledTimes(2);
  change();
  deliver(success());
  expect(await result).toMatchObject({ name: 'AbortError' });
});

it.each(['access unavailable', 'mismatched ID', 'wrong delay', 'duplicate code'])('does not retry a 503 with %s', async variant => {
  fetch.mockImplementationOnce((url, options) => refused(url, options, variant));
  await expect(search()).rejects.toMatchObject({ status: 503 });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([
  ['another read', { path: '/api/v2/appointments/search' }],
  ['only recent patients', { body: { q: '' } }],
  ['a short term', { body: { q: ' x ' } }],
  ['no cancellation signal', { signal: undefined }],
  ['a caller header', { headers: { 'X-Request-ID': webcrypto.randomUUID() } }],
  ['query parameters', { query: { limit: 3 } }],
  ['path parameters', { pathParams: { id: 'unused' } }],
  ['form data', { body: new FormData() }],
])('excludes requests with %s from recovery', async (_, overrides) => {
  await expect(search(overrides)).rejects.toMatchObject({ status: 503 });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([
  ['the tab is hidden', () => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  }],
  ['the device sleeps', () => vi.setSystemTime(Date.now() + 3000)],
  ['the connection goes offline', () => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)],
])('returns the original refusal without another dispatch if %s', async (_, change) => {
  const result = search().catch(error => error);
  await vi.dynamicImportSettled();
  change();
  await vi.advanceTimersByTimeAsync(3000);
  expect(await result).toMatchObject({ status: 503, data: { error: { code: 'admission_rejected' } } });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('never retries an unrelated workflow command with a matching refusal', async () => {
  activateWriteUncertainty(principal);
  await expect(search({ path: '/api/v2/clinical/prescriptions', body: {} })).rejects.toMatchObject({ status: 503 });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(getWriteUncertaintySnapshot().entries).toEqual([]);
});
