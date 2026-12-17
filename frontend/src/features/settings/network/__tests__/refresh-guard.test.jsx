import { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { BreadcrumbProvider } from '@/components/layout/PageBreadcrumb';
import { AuthContext } from '@/lib/auth/AuthContext';
import { configureV2ApiClient, getV2ClientScopeKey, v2Api, v2Request, __resetV2ApiClientForTests } from '@/lib/api/v2/client';
import { currentConfirmedNetworkDecision, currentNetworkAuthorityScope } from '@/lib/api/v2/networkAccessGuard';
import { isCurrentReadDenial } from '@/lib/api/v2/readDenials';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NetworkAccessBoundary } from '../NetworkAccessBoundary';
import { writeChallenge } from '@/tests/writeChallenge';
import { networkDecision } from './fixtures';
import { fixtureClock, jwtFor, token as authToken } from '@/features/auth/__tests__/fixtures';
import { webcrypto } from 'node:crypto';

const originalFetch = globalThis.fetch; const runtime = window.__HMS_RUNTIME_CONFIG__; let client; let token; let oldToken; let refreshReply; let boundaryUser; let passwordAuthTime;
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
function prepareSession(authTime = Math.floor(Date.now() / 1000) - 5) {
  const initial = authToken(); const issued = Math.floor(Date.now() / 1000); passwordAuthTime = authTime;
  initial.user.auth_security.assurance_version = 0;
  initial.access_token = jwtFor(initial, { session_id: '99999999-0000-4000-8000-000000000020', auth_time: authTime, iat: issued, exp: issued + 600 });
  initial.user.auth_security.auth_clock = fixtureClock(Date.now(), initial.access_token);
  oldToken = initial.access_token; token = oldToken;
  refreshReply = structuredClone(initial); delete refreshReply.status;
  // Routine refresh rotates the actual session identifier, retaining the
  // original password proof and ordinary no-factor policy/authority.
  refreshReply.access_token = jwtFor(refreshReply, { session_id: '99999999-0000-4000-8000-000000000021', auth_time: authTime, iat: issued, exp: issued + 600 });
  refreshReply.user.auth_security.auth_clock = fixtureClock(Date.now(), refreshReply.access_token);
  boundaryUser = { id: initial.user.id, email: initial.user.email, facilityCode: initial.user.facility_code, accessContext: initial.user, adminAccess: { capabilities: [] } };
}
function decisionFor(bearer, changes = {}) { const now = Date.now(); return { ...networkDecision, reauth_expires_at: null, evaluated_at: new Date(now).toISOString(), auth_clock: fixtureClock(now, bearer), ...changes }; }
beforeEach(() => { vi.stubGlobal('crypto', webcrypto); prepareSession(); window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' }; __resetV2ApiClientForTests(); configureV2ApiClient({ getAccessToken: () => token, setAccessToken: (value) => { token = value; }, getFacilityCode: () => 'HMS', canRefreshSession: () => true }); client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: 2 } } }); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); client.clear(); globalThis.fetch = originalFetch; window.__HMS_RUNTIME_CONFIG__ = runtime; __resetV2ApiClientForTests(); });
function mount(children) { return render(<AuthContext.Provider value={{ user: boundaryUser, login: vi.fn(), logout: vi.fn() }}><QueryClientProvider client={client}><MemoryRouter><HelmetProvider><BreadcrumbProvider><NetworkAccessBoundary><p>Synthetic clinical workspace</p>{children}</NetworkAccessBoundary></BreadcrumbProvider></HelmetProvider></MemoryRouter></QueryClientProvider></AuthContext.Provider>); }

it.each(['patient_access_denied', 'network_access_denied', 'unrecognized', null])('distinguishes Chronicle denial %s at the mounted network boundary', async code => {
  const id = '99999999-0000-4000-8000-000000000030';
  const patientDenial = code === 'patient_access_denied';
  let networkReads = 0;
  globalThis.fetch = vi.fn(async url => {
    const path = new URL(url).pathname;
    if (path === '/api/v2/auth/network-access') {
      networkReads += 1;
      const decision = networkReads === 1 ? {} : { classification: 'offsite', mode: 'deny', access_allowed: false, read_only: true, reason: 'offsite_denied' };
      return json({ data: decisionFor(token, decision) });
    }
    expect(path).toBe(`/api/v2/patients/${id}/chronicle`);
    return code ? json({ error: { code } }, 403) : new Response('{', { status: 403, headers: { 'content-type': 'application/json' } });
  });
  mount();
  await screen.findByText('Synthetic clinical workspace');
  let denial;
  await act(async () => {
    denial = await v2Api.getPatientChronicle({ id }).catch(error => error);
  });
  expect(denial).toMatchObject({ status: 403, data: { error: { code: code || 'request_denied' } } });
  expect(isCurrentReadDenial(denial)).toBe(true);
  if (patientDenial) {
    expect(screen.getByText('Synthetic clinical workspace')).toBeVisible();
    expect(networkReads).toBe(1);
  } else {
    await screen.findByRole('heading', { name: 'Network access' });
    await waitFor(() => expect(networkReads).toBeGreaterThan(1));
    await waitFor(() => expect(screen.queryByText('Synthetic clinical workspace')).not.toBeInTheDocument());
  }
});

it('waits for authoritative rotated-scope status before replaying a definitively unauthorized request, preserving body and signal', async () => {
  let finishStatus; let workflowCalls = 0; const bodies = []; const signals = [];
  globalThis.fetch = vi.fn(async (url, options) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/auth/network-access')) return token === oldToken ? json({ data: decisionFor(token) }) : new Promise((resolve) => { const bearer = token; finishStatus = () => resolve(json({ data: decisionFor(bearer) })); });
    if (path.endsWith('/auth/refresh')) return json({ data: refreshReply });
    workflowCalls += 1; bodies.push(options.body); signals.push(options.signal); return workflowCalls === 1 ? writeChallenge(url, options) : json({ data: { saved: true } });
  });
  mount(); await screen.findByText('Synthetic clinical workspace'); const signal = new AbortController().signal; let completed = false; let pending;
  await act(async () => { pending = v2Request({ method: 'POST', path: '/api/v2/clinical/prescriptions', body: { synthetic: 'unchanged' }, signal }).then((value) => { completed = true; return value; }); }); await waitFor(() => expect(finishStatus).toBeTypeOf('function')); expect(workflowCalls).toBe(1); expect(completed).toBe(false); expect(screen.queryByText('Synthetic clinical workspace')).not.toBeVisible(); await act(async () => finishStatus()); await waitFor(() => expect(completed).toBe(true)); await expect(pending).resolves.toEqual({ data: { saved: true } }); expect(workflowCalls).toBe(2); expect(bodies[1]).toBe(bodies[0]); expect(signals).toEqual([signal, signal]);
});
it('never treats a token refresh as fresh credential proof for an expired offsite write', async () => {
  prepareSession(Math.floor(Date.now() / 1000) - 901);
  let workflowCalls = 0;
  globalThis.fetch = vi.fn(async (url, options) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/auth/network-access')) return json({ data: decisionFor(token, token === oldToken ? { mode: 'fresh_reauth' } : { classification: 'offsite', mode: 'fresh_reauth', reason: 'reauth_required', read_only: true, reauth_required: true, reauth_expires_at: new Date((passwordAuthTime + 900) * 1000).toISOString() }) });
    if (path.endsWith('/auth/refresh')) return json({ data: refreshReply }); workflowCalls += 1; return writeChallenge(url, options);
  });
  mount(); await screen.findByText('Synthetic clinical workspace'); let pending; let result; await act(async () => { pending = v2Request({ method: 'POST', path: '/api/v2/clinical/prescriptions', body: { synthetic: true } }).catch((error) => { result = error; return error; }); }); await waitFor(() => expect(result).toMatchObject({ status: 403 })); await expect(pending).resolves.toMatchObject({ status: 403 }); expect(workflowCalls).toBe(1);
});

it('removes retained clinical content at the original credential deadline while a denial-triggered network read stays held', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-11-04T10:00:00Z')); prepareSession();
  const deadline = new Date(Date.now() + 1000).toISOString(); let holdStatus = false; const statusRequests = [];
  globalThis.fetch = vi.fn(async url => {
    const path = new URL(url).pathname;
    if (path.endsWith('/auth/network-access')) {
      if (holdStatus) return new Promise(resolve => statusRequests.push(resolve));
      return json({ data: decisionFor(token, { classification: 'offsite', mode: 'fresh_reauth', reason: 'offsite_fresh_reauth', reauth_expires_at: deadline }) });
    }
    return json({ error: { code: 'forbidden' } }, 403);
  });
  mount(); await screen.findByText('Synthetic clinical workspace'); holdStatus = true;
  await act(async () => { await expect(v2Request({ method: 'GET', path: '/api/v2/system/deployment-capabilities' })).rejects.toMatchObject({ status: 403 }); });
  await waitFor(() => expect(statusRequests.length).toBeGreaterThan(0));
  expect(screen.getByText('Synthetic clinical workspace')).not.toBeVisible();
  await act(async () => vi.advanceTimersByTimeAsync(1100));
  await screen.findByText('A fresh sign-in is required');
  expect(screen.queryByText('Synthetic clinical workspace')).not.toBeInTheDocument();
  expect(fetch.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(0);
});

it.each([503, 403])('handles an actual denial-triggered network %i without retaining clinical content past its original deadline', async status => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date('2026-11-04T10:00:00Z')); prepareSession();
  const deadline = new Date(Date.now() + 1000).toISOString(); let statusFailure = false, statusReads = 0;
  globalThis.fetch = vi.fn(async url => {
    const path = new URL(url).pathname;
    if (path.endsWith('/auth/network-access')) {
      statusReads += 1;
      return statusFailure ? json({ error: { code: status === 403 ? 'forbidden' : 'unavailable' } }, status)
        : json({ data: decisionFor(token, { classification: 'offsite', mode: 'fresh_reauth', reason: 'offsite_fresh_reauth', reauth_expires_at: deadline }) });
    }
    return json({ error: { code: 'forbidden' } }, 403);
  });
  mount(); await screen.findByText('Synthetic clinical workspace'); statusFailure = true;
  await act(async () => { await expect(v2Request({ method: 'GET', path: '/api/v2/system/deployment-capabilities' })).rejects.toMatchObject({ status: 403 }); });
  await waitFor(() => expect(client.getQueryCache().findAll().some(query => query.state.error?.status === status)).toBe(true));
  expect(statusReads).toBeGreaterThanOrEqual(2);
  if (status === 503) expect(screen.getByText('Synthetic clinical workspace')).not.toBeVisible();
  else expect(screen.queryByText('Synthetic clinical workspace')).not.toBeInTheDocument();
  await act(async () => vi.advanceTimersByTimeAsync(1100));
  expect(screen.queryByText('Synthetic clinical workspace')).not.toBeInTheDocument();
  expect(fetch.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(0);
});

function holdStatusAfterMount(changes = {}, children) {
  const held = [];
  globalThis.fetch = vi.fn(async (url, options) => {
    expect(new URL(url).pathname).toBe('/api/v2/auth/network-access');
    expect(options.method).toBe('GET');
    if (fetch.mock.calls.length === 1) return json({ data: decisionFor(token, changes) });
    return new Promise(resolve => held.push({
      signal: options.signal,
      finish: (decision = {}) => resolve(json({ data: decisionFor(token, decision) })),
    }));
  });
  mount(children);
  return held;
}

const linkEvent = type => window.dispatchEvent(new Event(type));

it('conceals the retained workspace and blocks dispatch through reconnect until fresh authority arrives', async () => {
  const held = holdStatusAfterMount();
  const workspace = await screen.findByText('Synthetic clinical workspace');
  const write = () => v2Request({ method: 'POST', path: '/api/v2/clinical/prescriptions', body: {} });
  try {
    const confirmed = () => currentConfirmedNetworkDecision(getV2ClientScopeKey(), currentNetworkAuthorityScope());
    expect(confirmed()?.access_allowed).toBe(true);
    await act(async () => {
      linkEvent('offline');
      // A pending callback can reach preflight before React commits the notice.
      expect(confirmed()).toBeNull();
    });
    expect(workspace).not.toBeVisible();
    expect(workspace.closest('[inert]')).not.toBeNull();
    expect(screen.getByText('You’re offline')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Refresh connection' })).toBeDisabled();
    await expect(write()).rejects.toMatchObject({ status: 403, data: { error: { code: 'network_access_unconfirmed' } } });
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => { linkEvent('online'); });
    await waitFor(() => expect(held).toHaveLength(1));
    expect(screen.queryByText('You’re offline')).toBeNull();
    expect(screen.getByText('Checking network access')).toBeVisible();
    expect(workspace).not.toBeVisible();
    await expect(write()).rejects.toMatchObject({ status: 403 });
    await act(async () => held[0].finish());
    await waitFor(() => expect(workspace).toBeVisible());
    expect(screen.getByText('Synthetic clinical workspace')).toBe(workspace);
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => { linkEvent('online'); });
  }
});

it('cancels the old status check on a brief link loss and discards the workspace on fresh denial', async () => {
  const held = holdStatusAfterMount();
  const workspace = await screen.findByText('Synthetic clinical workspace');
  await act(async () => { void client.invalidateQueries(); });
  await waitFor(() => expect(held).toHaveLength(1));
  await act(async () => { linkEvent('offline'); linkEvent('online'); });
  expect(held[0].signal.aborted).toBe(true);
  await waitFor(() => expect(held).toHaveLength(2));
  await act(async () => held[0].finish());
  expect(workspace).not.toBeVisible();
  await act(async () => held[1].finish({ classification: 'offsite', mode: 'deny', access_allowed: false, read_only: true, reason: 'offsite_denied' }));
  await screen.findByText('Workflow access is blocked on this network');
  expect(workspace).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(3);
});

it('discards an offline workflow at its original credential deadline without polling or dispatch', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
  holdStatusAfterMount({ classification: 'offsite', mode: 'fresh_reauth', reason: 'offsite_fresh_reauth', reauth_expires_at: new Date(Date.now() + 1000).toISOString() });
  const workspace = await screen.findByText('Synthetic clinical workspace');
  try {
    await act(async () => { linkEvent('offline'); });
    expect(workspace).not.toBeVisible();
    await act(async () => vi.advanceTimersByTimeAsync(16000));
    expect(workspace).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => { linkEvent('online'); });
  }
});

function ClinicalDialog() {
  const [draft, setDraft] = useState('');
  return <Dialog open>
    <DialogContent>
      <DialogTitle>Synthetic review</DialogTitle>
      <DialogDescription>Review the synthetic draft</DialogDescription>
      <input aria-label="Synthetic draft" value={draft} onChange={event => setDraft(event.target.value)} />
    </DialogContent>
  </Dialog>;
}

it('conceals an open portaled dialog and releases network controls until fresh approval', async () => {
  const held = holdStatusAfterMount({}, <ClinicalDialog />);
  const dialog = await screen.findByRole('dialog', { name: 'Synthetic review' });
  expect(dialog.parentElement).toBe(document.body);
  fireEvent.change(screen.getByLabelText('Synthetic draft'), { target: { value: 'Unsent test' } });
  try {
    await act(async () => { linkEvent('offline'); });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByLabelText('Synthetic draft')).toBeNull();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeVisible();
    expect(document.body.style.pointerEvents).not.toBe('none');
    await act(async () => { linkEvent('online'); });
    await waitFor(() => expect(held).toHaveLength(1));
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => held[0].finish());
    await screen.findByRole('dialog', { name: 'Synthetic review' });
    expect(screen.getByLabelText('Synthetic draft')).toHaveValue('Unsent test');
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => { linkEvent('online'); });
  }
});
