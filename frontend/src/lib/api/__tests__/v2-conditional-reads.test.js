import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Api, v2Request,
} from '@/lib/api/v2/client';
import { markSpeculativeRead } from '@/lib/api/v2/speculativeRead';
import { isCurrentReadDenial } from '@/lib/api/v2/readDenials';
import {
  acknowledgeWriteReview, activateWriteUncertainty, assertExactWriteRecoveryReviewCurrent,
  assertWriteRecoveryReadCurrent, getWriteUncertaintySnapshot,
} from '@/lib/api/v2/writeUncertainty';
import { subscribeFactorRequirement } from '@/shared/lib/factorRequiredSignal';
import { serverClock, serverClockSource } from '@/shared/lib/serverClock';
import { bindModeledNetworkGuard } from '@/tests/networkClockModel';

const runtime = window.__HMS_RUNTIME_CONFIG__;
const principal = {
  id: 'synthetic-user', facility_id: 'synthetic-facility', active_profile: 'hospital',
  permission_version: 1, session_version: 1,
};
const authority = 'synthetic-authority';
const allowed = { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 };
const path = '/api/v2/patients';
const etag = 'W/"1122334455667788"';
const changedTag = 'W/"8877665544332211"';
const page = { data: [{ version: 1 }], meta: { marker: 'synthetic-volatile-body' } };
const headers = { ETag: etag, 'Cache-Control': 'private, no-cache', Vary: 'Authorization, Accept-Encoding' };
const ok = (value = page, extra = {}) => Response.json(value, { headers: { ...headers, ...extra } });
const unchanged = (tag = etag) => new Response(null, { status: 304, headers: { ...headers, ETag: tag } });
const condition = () => new Headers(fetch.mock.lastCall[1].headers).get('If-None-Match');
const read = (options = {}) => v2Request({ path, ...options });
let binding;

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn(async () => ok()));
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: '/api/v2' };
  __resetV2ApiClientForTests();
  configureV2ApiClient({
    getAccessToken: () => 'synthetic-Aa', getFacilityCode: () => 'QA', canRefreshSession: () => false,
  });
  binding = bindModeledNetworkGuard({
    transportScope: getV2ClientScopeKey(), authorityScope: authority, principal, readOwnerValue: 'owner-A',
  });
  binding.update({ confirmed: true, decision: allowed });
});

afterEach(() => {
  __resetV2ApiClientForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

it('revalidates the canonical query through the generated client without exposing mutable cached data', async () => {
  const stored = [localStorage, sessionStorage].map(storage => vi.spyOn(storage, 'setItem'));
  const first = await v2Api.getPatients({ query: { limit: 10, status: 'active' } });
  expect(condition()).toBeNull();
  first.data[0].version++;
  fetch.mockResolvedValueOnce(unchanged());
  const second = await v2Api.getPatients({ query: { status: 'active', limit: 10 } });
  expect(condition()).toBe(etag);
  expect(fetch.mock.lastCall[1].cache).toBe('no-store');
  expect(second).toEqual(page);
  expect(second).not.toBe(first);
  expect(serverClockSource(second)?.current()).toBe(true);
  expect(serverClock(second)).toBeNull();
  for (const writes of stored) {
    const persisted = writes.mock.calls.flat().join('');
    expect(persisted).not.toContain(page.meta.marker);
    expect(persisted).not.toContain(etag);
  }
  await v2Api.getPatients({ query: { status: 'active', limit: 20 } });
  expect(condition()).toBeNull();
});

it('replaces changed representations and validates the confirmed body on each 304', async () => {
  await read();
  const next = { data: [{ version: 2 }] };
  fetch.mockResolvedValueOnce(ok(next, { ETag: changedTag }));
  await expect(read()).resolves.toEqual(next);
  expect(condition()).toBe(etag);
  fetch.mockResolvedValueOnce(unchanged(changedTag));
  const validateResponse = vi.fn();
  await expect(read({ validateResponse })).resolves.toEqual(next);
  expect(condition()).toBe(changedTag);
  expect(validateResponse).toHaveBeenCalledExactlyOnceWith(next);
});

it('isolates adapter mutations from the original and revalidated representations', async () => {
  const validateResponse = vi.fn(value => { value.data[0].version++; });
  await expect(read({ validateResponse })).resolves.toEqual(page);
  fetch.mockResolvedValueOnce(unchanged());
  await expect(read({ validateResponse })).resolves.toEqual(page);
  expect(condition()).toBe(etag);
  expect(validateResponse).toHaveBeenCalledTimes(2);
  fetch.mockResolvedValueOnce(unchanged());
  await expect(read()).resolves.toEqual(page);
});

it('isolates Chronicle validators by exact patient while keeping the clock source templated', async () => {
  const first = webcrypto.randomUUID(), second = webcrypto.randomUUID();
  await v2Api.getPatientChronicle({ id: first });
  await v2Api.getPatientChronicle({ id: second });
  expect(condition()).toBeNull();
  fetch.mockResolvedValueOnce(unchanged());
  const response = await v2Api.getPatientChronicle({ id: first });
  expect(condition()).toBe(etag);
  expect(serverClockSource(response).path).toBe('/api/v2/patients/{id}/chronicle');
});

it.each([
  ['user', { id: 'other-user' }], ['facility', { facility_id: 'other-facility' }],
  ['profile', { active_profile: 'clinic' }], ['permission', { permission_version: 2 }],
  ['session', { session_version: 2 }],
])('forgets validators across a %s switch even after switching back', async (_, change) => {
  await read();
  binding.update({ confirmed: true, decision: allowed, principal: { ...principal, ...change } });
  await read();
  expect(condition()).toBeNull();
  binding.update({ confirmed: true, decision: allowed, principal });
  await read();
  expect(condition()).toBeNull();
});

it('does not confuse distinct raw tokens with colliding public scope hashes', async () => {
  const scope = getV2ClientScopeKey();
  await read();
  configureV2ApiClient({ getAccessToken: () => 'synthetic-BB' });
  expect(getV2ClientScopeKey()).toBe(scope);
  await read();
  expect(condition()).toBeNull();
});

it.each([401, 403])('drops the representation on HTTP %i and preserves denial handling', async status => {
  await read();
  const onReadDenied = vi.fn();
  fetch.mockResolvedValueOnce(Response.json({ error: { code: 'permission_denied' } }, { status }));
  const failure = await read({ onReadDenied, skipAuthRefresh: true }).catch(error => error);
  expect(condition()).toBe(etag);
  expect(failure.status).toBe(status);
  expect(isCurrentReadDenial(failure)).toBe(status === 403);
  expect(onReadDenied).toHaveBeenCalledTimes(status === 403 ? 1 : 0);
  await read();
  expect(condition()).toBeNull();
});

async function pendingRead(response = unchanged(), validator = etag) {
  let dispatch, deliver;
  const started = new Promise(resolve => { dispatch = resolve; });
  const controller = new AbortController();
  fetch.mockImplementationOnce(() => new Promise(resolve => {
    deliver = () => resolve(response);
    dispatch();
  }));
  const result = read({ signal: controller.signal });
  await started;
  expect(condition()).toBe(validator);
  return { result, controller, deliver };
}

it('skips speculative dispatch if the link slows during request preparation and still admits a deliberate read', async () => {
  const connection = { effectiveType: '4g' };
  vi.stubGlobal('navigator', { connection, onLine: true, userAgent: navigator.userAgent });
  const { signal } = new AbortController();
  markSpeculativeRead(signal);
  const pending = read({ signal });
  connection.effectiveType = '3g';
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).not.toHaveBeenCalled();
  await read();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('does not dispatch after a committed owner change while preparing the request key', async () => {
  await read();
  const result = read();
  binding.observeReadOwner('owner-B');
  binding.observeReadOwner('owner-A');
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('rejects an older 304 when a concurrent 200 already replaced that representation', async () => {
  await read();
  const { result, deliver } = await pendingRead();
  const next = { data: [{ version: 2 }] };
  fetch.mockResolvedValueOnce(ok(next, { ETag: changedTag }));
  await read();
  deliver();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  fetch.mockResolvedValueOnce(unchanged(changedTag));
  await expect(read()).resolves.toEqual(next);
});

it.each([false, true])('a late 200 cannot replace a newer 200, warm cache = %s', async warm => {
  if (warm) await read();
  const older = ok({ data: [{ version: 2 }] }, { ETag: 'W/"2222222222222222"' });
  const { result, deliver } = await pendingRead(older, warm ? etag : null);
  const latest = { data: [{ version: 3 }] };
  fetch.mockResolvedValueOnce(ok(latest, { ETag: changedTag }));
  await expect(read()).resolves.toEqual(latest);
  deliver();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  fetch.mockResolvedValueOnce(unchanged(changedTag));
  await expect(read()).resolves.toEqual(latest);
  expect(condition()).toBe(changedTag);
});

it('two untagged 200s cannot confirm the same revision when the older one arrives last', async () => {
  const { result, deliver } = await pendingRead(Response.json(page), null);
  const latest = { data: [{ version: 2 }] };
  fetch.mockResolvedValueOnce(Response.json(latest));
  await expect(read()).resolves.toEqual(latest);
  deliver();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
  await read();
  expect(condition()).toBeNull();
});

it('cannot renew an expired network clock with an in-flight 304', async () => {
  let tick = 100;
  vi.spyOn(performance, 'now').mockImplementation(() => tick);
  binding.update({ confirmed: true, decision: allowed });
  await read();
  const { result, deliver } = await pendingRead();
  tick += 600_001;
  deliver();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
});

it.each(['owner', 'policy', 'network denial', 'cancellation'])('rejects in-flight 304 after %s', async change => {
  await read();
  const { result, controller, deliver } = await pendingRead();
  if (change === 'owner') {
    binding.observeReadOwner('owner-B');
    binding.observeReadOwner('owner-A');
  } else if (change === 'cancellation') {
    controller.abort();
  } else {
    const update = change === 'policy' ? { policy_version: 2 } : { access_allowed: false };
    binding.update({ confirmed: true, decision: { ...allowed, ...update } });
    binding.update({ confirmed: true, decision: allowed });
  }
  deliver();
  await expect(result).rejects.toMatchObject({ name: 'AbortError' });
});

it('rejects unsolicited and mismatched 304s without silently retrying', async () => {
  fetch.mockResolvedValueOnce(unchanged());
  await expect(read()).rejects.toMatchObject({ name: 'AbortError' });
  await read();
  fetch.mockResolvedValueOnce(unchanged(changedTag));
  await expect(read()).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).toHaveBeenCalledTimes(3);
});

it.each(['/api/v2/auth/me', '/api/v2/auth/network-access', '/api/v2/admin/network-policy'])(
  'never revalidates clock authority through %s', async protectedPath => {
    await read({ path: protectedPath });
    const fresh = await read({ path: protectedPath });
    expect(condition()).toBeNull();
    expect(serverClockSource(fresh)).toBeTruthy();
  },
);

it('excludes no-store responses and evicts the least recently used of 200 distinct pages', async () => {
  const cursor = n => read({ query: { cursor: String(n) } });
  fetch.mockResolvedValueOnce(ok(page, { 'Cache-Control': 'private, no-store' }));
  await cursor(0);
  await cursor(0);
  expect(condition()).toBeNull();
  for (let i = 1; i < 200; i++) await cursor(i);
  fetch.mockResolvedValueOnce(unchanged());
  await cursor(0);
  await cursor(200);
  await cursor(0);
  expect(condition()).toBe(etag);
  await cursor(1);
  expect(condition()).toBeNull();
});

async function loseWrite() {
  fetch.mockRejectedValueOnce(new TypeError('Synthetic lost response'));
  await expect(v2Api.postPatients({})).rejects.toMatchObject({ status: 0 });
  expect(condition()).toBeNull();
  expect(getWriteUncertaintySnapshot().entries).toMatchObject([{ reviewed: false }]);
  return getWriteUncertaintySnapshot().entries[0].id;
}

it('a 304 dispatched after a lost write establishes fresh review only for its own response', async () => {
  activateWriteUncertainty(principal, { authority, transport: getV2ClientScopeKey() });
  const retained = await read();
  const id = await loseWrite();
  fetch.mockResolvedValueOnce(unchanged());
  const fresh = await read();
  expect(condition()).toBe(etag);
  expect(() => assertWriteRecoveryReadCurrent(fresh)).not.toThrow();
  expect(() => assertExactWriteRecoveryReviewCurrent(fresh, id)).not.toThrow();
  expect(() => assertExactWriteRecoveryReviewCurrent(retained, id)).toThrow();
  expect(getWriteUncertaintySnapshot().entries).toMatchObject([{ id, reviewed: true }]);
  await acknowledgeWriteReview(id, principal);
  expect(getWriteUncertaintySnapshot().entries).toEqual([]);
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('a 304 already in flight before the lost write cannot review it', async () => {
  activateWriteUncertainty(principal, { authority, transport: getV2ClientScopeKey() });
  await read();
  const { result, deliver } = await pendingRead();
  const id = await loseWrite();
  deliver();
  await expect(result).resolves.toEqual(page);
  await expect(acknowledgeWriteReview(id, principal)).rejects.toMatchObject({ status: 409 });
  expect(getWriteUncertaintySnapshot().entries).toMatchObject([{ id, reviewed: false }]);
});

it.each([200, 304])('preserves distinct review evidence when a concurrent %i confirms the same tag', async status => {
  activateWriteUncertainty(principal, { authority, transport: getV2ClientScopeKey() });
  await read();
  const id = await loseWrite();
  const { result, deliver } = await pendingRead();
  fetch.mockResolvedValueOnce(status === 304 ? unchanged() : ok());
  const newer = await read();
  deliver();
  const earlier = await result;
  expect(earlier).toEqual(newer);
  expect(earlier).not.toBe(newer);
  for (const response of [earlier, newer]) {
    expect(() => assertExactWriteRecoveryReviewCurrent(response, id)).not.toThrow();
  }
  await acknowledgeWriteReview(id, principal);
});

it('a replaced 304 cannot publish an old recovery review after asynchronous bookkeeping', async () => {
  activateWriteUncertainty(principal, { authority, transport: getV2ClientScopeKey() });
  await read();
  const id = await loseWrite();
  let entered, resume;
  const paused = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { resume = resolve; });
  // Install the pause after validation, so it affects recovery hashing only.
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  fetch.mockResolvedValueOnce(unchanged());
  const pending = read({ validateResponse() {
    vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(async (...args) => {
      entered();
      await gate;
      return digest(...args);
    });
  } });
  let latest;
  try {
    await paused;
    expect(condition()).toBe(etag);
    fetch.mockResolvedValueOnce(ok({ data: [{ version: 2 }] }, { ETag: changedTag }));
    latest = await read();
  } finally {
    resume();
  }
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(() => assertExactWriteRecoveryReviewCurrent(latest, id)).not.toThrow();
  await acknowledgeWriteReview(id, principal);
});

it.each([200, 304])('intent %i warms validators without publishing time or unknown-write review', async status => {
  activateWriteUncertainty(principal, { authority, transport: getV2ClientScopeKey() });
  if (status === 304) await read();
  const id = await loseWrite();
  const { signal } = new AbortController();
  markSpeculativeRead(signal);
  fetch.mockResolvedValueOnce(status === 304 ? unchanged() : ok());
  const speculative = await read({ signal });
  expect(serverClockSource(speculative)).toBeNull();
  expect(() => assertWriteRecoveryReadCurrent(speculative)).toThrow();
  expect(getWriteUncertaintySnapshot().entries).toMatchObject([{ id, reviewed: false }]);
  fetch.mockResolvedValueOnce(unchanged());
  const mounted = await read();
  expect(condition()).toBe(etag);
  expect(() => assertExactWriteRecoveryReviewCurrent(mounted, id)).not.toThrow();
  await acknowledgeWriteReview(id, principal);
});

it('a speculative denial still revokes earlier evidence', async () => {
  activateWriteUncertainty(principal, { authority, transport: getV2ClientScopeKey() });
  const id = await loseWrite();
  const prior = await read();
  expect(() => assertExactWriteRecoveryReviewCurrent(prior, id)).not.toThrow();
  const { signal } = new AbortController();
  markSpeculativeRead(signal);
  fetch.mockResolvedValueOnce(Response.json({ error: { code: 'permission_denied' } }, { status: 403 }));
  await expect(read({ signal })).rejects.toMatchObject({ status: 403 });
  expect(() => assertExactWriteRecoveryReviewCurrent(prior, id)).toThrow();
  expect(getWriteUncertaintySnapshot().entries).toMatchObject([{ id, reviewed: false }]);
});

it('never uses a speculative signal for writes, authentication, or unconfirmed access', async () => {
  const { signal } = new AbortController();
  markSpeculativeRead(signal);
  await expect(read({ method: 'POST', signal })).rejects.toMatchObject({ name: 'AbortError' });
  await expect(read({ path: '/api/v2/auth/me', signal })).rejects.toMatchObject({ name: 'AbortError' });
  binding.update({ confirmed: false });
  await expect(read({ signal })).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).not.toHaveBeenCalled();
});

it.each([401, 403])('a speculative %i cannot trigger token refresh or a credential prompt', async status => {
  const canRefreshSession = vi.fn(() => true);
  configureV2ApiClient({ canRefreshSession });
  const prompt = vi.fn();
  const unsubscribe = subscribeFactorRequirement(prompt);
  try {
    const { signal } = new AbortController();
    markSpeculativeRead(signal);
    fetch.mockResolvedValueOnce(Response.json({ error: { code: 'reauth_required' } }, { status }));
    await expect(read({ signal })).rejects.toMatchObject({ status });
    expect(prompt).not.toHaveBeenCalled();
    expect(canRefreshSession).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledOnce();
  } finally {
    unsubscribe();
  }
});
