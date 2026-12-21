import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureV2ApiClient, getV2ClientScopeKey, v2Request, __resetV2ApiClientForTests } from '@/lib/api/v2/client';
import { waitForNetworkWriteAccess } from '@/lib/api/v2/networkAccessGuard';
import { bindModeledNetworkGuard as bindNetworkAccessGuard } from '@/tests/networkClockModel';
import { writeChallenge } from '@/tests/writeChallenge';
import { networkDecision, unrestrictedDecision } from './fixtures';
import { webcrypto } from 'node:crypto';

const originalFetch = globalThis.fetch; const originalRuntime = window.__HMS_RUNTIME_CONFIG__; let token;
beforeEach(() => { vi.stubGlobal('crypto', webcrypto); token = 'synthetic-token'; window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' }; __resetV2ApiClientForTests(); configureV2ApiClient({ getAccessToken: () => token, getFacilityCode: () => 'HMS', canRefreshSession: () => false }); globalThis.fetch = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ data: { confirmed: true } }), { headers: { 'content-type': 'application/json' } })); });
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); globalThis.fetch = originalFetch; window.__HMS_RUNTIME_CONFIG__ = originalRuntime; __resetV2ApiClientForTests(); });
const post = (path) => v2Request({ method: 'POST', path, pathParams: { id: '00000000-0000-4000-8000-000000000001' }, body: { synthetic: true } });
function bind(decision = networkDecision) { const lease = bindNetworkAccessGuard({ transportScope: getV2ClientScopeKey(), authorityScope: 'authority-1' }); if (decision) lease.update({ confirmed: true, decision }); return lease; }
describe('real fetch boundary network write preflight', () => {
  it('prevents every workflow write before a current decision is confirmed and after a failed read', async () => { const lease = bind(null); await expect(post('/api/v2/clinical/prescriptions')).rejects.toMatchObject({ status: 403 }); expect(globalThis.fetch).not.toHaveBeenCalled(); lease.update({ confirmed: true, decision: networkDecision }); await post('/api/v2/clinical/prescriptions'); expect(globalThis.fetch).toHaveBeenCalledTimes(1); lease.update({ confirmed: false, decision: networkDecision }); await expect(post('/api/v2/clinical/prescriptions')).rejects.toMatchObject({ status: 403 }); expect(globalThis.fetch).toHaveBeenCalledTimes(1); });
  it('allows exact read-POST and credential lifecycle contracts in readonly mode without exempting lookups or policy writes', async () => {
    bind({ ...networkDecision, read_only: true }); for (const path of ['/api/v2/patients/search', '/api/v2/appointments/search', '/api/v2/encounters/search', '/api/v2/admin/audit-events/search']) await post(path); await post('/api/v2/auth/login'); await post('/api/v2/billing/settlements/{id}/lines/search'); await post('/auth/sessions/00000000-0000-4000-8000-000000000001/revoke'); expect(globalThis.fetch).toHaveBeenCalledTimes(7);
    for (const path of ['/api/v2/patients/identity/lookup', '/api/v2/auth/password/other', '/api/v2/auth/sessions/not-a-uuid/revoke', '/api/v2/admin/network-policy/preview', '/api/v2/clinical/prescriptions/search']) await expect(post(path)).rejects.toMatchObject({ status: 403 });
    await expect(v2Request({ method: 'PATCH', path: '/api/v2/auth/me', body: {} })).rejects.toMatchObject({ status: 403 }); await expect(v2Request({ method: 'PUT', path: '/api/v2/admin/network-policy', body: {} })).rejects.toMatchObject({ status: 403 }); expect(globalThis.fetch).toHaveBeenCalledTimes(7);
  });
  it('does not reuse an approved decision after transport or authority changes or unmount', async () => {
    const prior = bind(); token = 'rotated-synthetic-token'; await expect(post('/api/v2/clinical/prescriptions')).rejects.toMatchObject({ status: 403 }); const next = bind(null); prior.update({ confirmed: true, decision: networkDecision }); await expect(post('/api/v2/clinical/prescriptions')).rejects.toMatchObject({ status: 403 }); next.update({ confirmed: true, decision: networkDecision }); await post('/api/v2/clinical/prescriptions'); next.release(); await expect(post('/api/v2/clinical/prescriptions')).rejects.toMatchObject({ status: 403 }); expect(globalThis.fetch).toHaveBeenCalledTimes(1); await post('/api/v2/auth/logout'); expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });
  it('checks the precise freshness deadline even without another poll or render', async () => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-10-16T00:00:00Z')); bind({ ...networkDecision, classification: 'offsite', mode: 'fresh_reauth', reason: 'offsite_fresh_reauth', reauth_expires_at: '2026-10-16T00:00:01Z' }); await post('/api/v2/clinical/prescriptions'); await vi.advanceTimersByTimeAsync(1000); await expect(post('/api/v2/clinical/prescriptions')).rejects.toMatchObject({ status: 403 }); expect(globalThis.fetch).toHaveBeenCalledTimes(1); });
  it('waits for the matching boundary scope and aborts a pending acknowledgement', async () => {
    const lease = bind(null); const signal = new AbortController(); let completed = false; const waiting = waitForNetworkWriteAccess({ transportScope: getV2ClientScopeKey(), authorityScope: 'authority-1', signal: signal.signal }).then(() => { completed = true; }); await Promise.resolve(); expect(completed).toBe(false); lease.update({ confirmed: true, decision: networkDecision }); await waiting; expect(completed).toBe(true);
    const abort = new AbortController(); const cancelled = waitForNetworkWriteAccess({ transportScope: 'different', authorityScope: 'authority-1', signal: abort.signal }); abort.abort(); await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
  });
  it.each(['different-account', 'same-account-new-permission-version'])('does not refresh or replay a delayed unauthorized body after authority changes to %s', async (authorityScope) => {
    let finish; globalThis.fetch.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; })); bind(); const pending = post('/api/v2/clinical/prescriptions').catch((error) => error);
    token = authorityScope === 'different-account' ? 'synthetic-account-B' : token; const replacement = bindNetworkAccessGuard({ transportScope: getV2ClientScopeKey(), authorityScope }); replacement.update({ confirmed: true, decision: networkDecision }); finish(new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Expired old context' } }), { status: 401, headers: { 'content-type': 'application/json' } })); await expect(pending).resolves.toMatchObject({ status: 403, data: { error: { code: 'request_scope_changed' } } }); expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
  it('does not overwrite the new account token when an earlier account refresh response arrives late', async () => {
    let finishRefresh; configureV2ApiClient({ setAccessToken: (value) => { token = value; }, canRefreshSession: () => true }); globalThis.fetch.mockImplementation(async (url) => new URL(url).pathname.endsWith('/auth/refresh') ? new Promise((resolve) => { finishRefresh = resolve; }) : new Response(JSON.stringify({ error: { code: 'unauthorized', message: 'Expired old context' } }), { status: 401, headers: { 'content-type': 'application/json' } })); bind(); const pending = post('/api/v2/clinical/prescriptions').catch((error) => error); await vi.waitFor(() => expect(finishRefresh).toBeTypeOf('function'));
    token = 'synthetic-account-B'; const replacement = bindNetworkAccessGuard({ transportScope: getV2ClientScopeKey(), authorityScope: 'different-account' }); replacement.update({ confirmed: true, decision: networkDecision }); finishRefresh(new Response(JSON.stringify({ data: { access_token: 'synthetic-old-account-refresh' } }), { headers: { 'content-type': 'application/json' } })); await expect(pending).resolves.toMatchObject({ status: 403, data: { error: { code: 'request_scope_changed' } } }); expect(token).toBe('synthetic-account-B'); expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });
  it('refuses a different refresh-cookie principal instead of installing it under the current account', async () => {
    const failed = vi.fn(); configureV2ApiClient({ setAccessToken: (value) => { token = value; }, canRefreshSession: () => true, onRefreshFailure: failed }); const lease = bindNetworkAccessGuard({ transportScope: getV2ClientScopeKey(), authorityScope: 'authority-B', principal: { id: 'synthetic-B', facility_id: 'facility-1', active_profile: 'hospital' } }); lease.update({ confirmed: true, decision: networkDecision }); globalThis.fetch.mockImplementation(async (url, request) => new URL(url).pathname.endsWith('/auth/refresh') ? new Response(JSON.stringify({ data: { access_token: 'wrong-account-token', user: { id: 'synthetic-A', facility_id: 'facility-1', active_profile: 'hospital' } } }), { headers: { 'content-type': 'application/json' } }) : writeChallenge(url, request));
    await expect(post('/api/v2/clinical/prescriptions')).rejects.toMatchObject({ status: 401 }); expect(failed).toHaveBeenCalledTimes(1); expect(token).toBe('synthetic-token'); expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });
  it.each(['network', 'unauthorized'])('does not sign out a newer account after an old refresh fails with %s', async (failure) => {
    let rejectRefresh; let finishRefresh; const failed = vi.fn(); configureV2ApiClient({ canRefreshSession: () => true, onRefreshFailure: failed });
    globalThis.fetch.mockImplementation(async (url) => new URL(url).pathname.endsWith('/auth/refresh') ? new Promise((resolve, reject) => { finishRefresh = resolve; rejectRefresh = reject; }) : new Response(JSON.stringify({ error: { code: 'unauthorized' } }), { status: 401, headers: { 'content-type': 'application/json' } }));
    bind(); const pending = post('/api/v2/clinical/prescriptions').catch((error) => error); await vi.waitFor(() => expect(finishRefresh).toBeTypeOf('function'));
    token = 'synthetic-account-B'; const replacement = bindNetworkAccessGuard({ transportScope: getV2ClientScopeKey(), authorityScope: 'different-account' }); replacement.update({ confirmed: true, decision: networkDecision });
    if (failure === 'network') rejectRefresh(new TypeError('Synthetic connection lost')); else finishRefresh(new Response(JSON.stringify({ error: { code: 'unauthorized' } }), { status: 401, headers: { 'content-type': 'application/json' } }));
    await expect(pending).resolves.toMatchObject({ status: 403, data: { error: { code: 'request_scope_changed' } } }); expect(failed).not.toHaveBeenCalled(); expect(token).toBe('synthetic-account-B'); expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });
});

it('permits ordinary writes until the server reports a published read-only policy', async () => {
  const lease = bind(unrestrictedDecision);
  await post('/api/v2/clinical/prescriptions');
  lease.update({ confirmed: true, decision: { ...networkDecision, classification: 'offsite', read_only: true, reason: 'offsite_readonly' } });
  await expect(post('/api/v2/clinical/prescriptions')).rejects.toMatchObject({ status: 403 });
  expect(globalThis.fetch).toHaveBeenCalledTimes(1);
});
