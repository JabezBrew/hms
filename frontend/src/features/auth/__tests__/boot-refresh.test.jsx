import { webcrypto } from 'node:crypto';
import { StrictMode, useLayoutEffect } from 'react';
import { QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NetworkAccessBoundary } from '@/features/settings/network/NetworkAccessBoundary';
import { __resetV2ApiClientForTests, v2Request } from '@/lib/api/v2/session';
import { AuthProvider, useAuth } from '@/lib/auth';
import { beginBootRefresh } from '@/lib/auth/bootRefresh';
import { getAuthValue, removeAuthValue, setAuthValue } from '@/lib/auth-storage';
import { queryClient } from '@/lib/react-query';
import { clearWorkflowContinuity } from '@/shared/lib/workflowContinuity';
import { actor, failure, json } from './fixtures';
import { clockNetwork, clockToken } from './clock-fixtures';

const runtime = window.__HMS_RUNTIME_CONFIG__;
const defaults = queryClient.getDefaultOptions();
const refreshPath = '/api/v2/auth/refresh';
const logoutPath = '/api/v2/auth/logout';
const networkPath = '/api/v2/auth/network-access';
const protectedPath = '/api/v2/clinics';
const calls = path => fetch.mock.calls.filter(([url]) => new URL(url).pathname === path);
const storedUser = () => setAuthValue('user', JSON.stringify({ id: actor, facilityCode: 'HMS', role: 'old-role' }));
let auth, refresh, network, logoutReply;

function deferred() {
  let resolve;
  const promise = new Promise(finish => { resolve = finish; });
  return { promise, resolve };
}

// Exercise the production provider, clocks and network boundary with synthetic server replies.
function Workflow() {
  const query = useQuery({
    queryKey: ['synthetic-clinics'],
    queryFn: () => v2Request({ path: protectedPath }),
  });
  return query.isSuccess ? <p>Clinics loaded</p> : null;
}

function Probe() {
  const value = useAuth();
  useLayoutEffect(() => { auth = value; }, [value]);
  return value.user && <NetworkAccessBoundary><Workflow /></NetworkAccessBoundary>;
}

function mount() {
  return render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/patients']}>
          <AuthProvider><Probe /></AuthProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </StrictMode>,
  );
}

beforeEach(() => {
  auth = null;
  refresh = deferred();
  network = deferred();
  logoutReply = () => json({});
  vi.stubGlobal('crypto', webcrypto);
  localStorage.clear();
  sessionStorage.clear();
  queryClient.clear();
  queryClient.setDefaultOptions({ queries: { retry: false, gcTime: 0 } });
  __resetV2ApiClientForTests();
  clearWorkflowContinuity();
  window.__HMS_RUNTIME_CONFIG__ = {
    apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2', defaultFacilityCode: 'HMS',
  };
  document.cookie = 'hms_v2_csrf=SYNTHETIC;path=/';
  vi.stubGlobal('fetch', vi.fn(async url => {
    const path = new URL(url).pathname;
    if (path === refreshPath) return refresh.promise;
    if (path === networkPath) { await network.promise; return json(clockNetwork()); }
    if (path === protectedPath) return json([]);
    if (path === logoutPath) return logoutReply();
    return failure('synthetic_unavailable', 404);
  }));
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
  __resetV2ApiClientForTests();
  clearWorkflowContinuity();
  localStorage.clear();
  sessionStorage.clear();
  document.cookie = 'hms_v2_csrf=;max-age=0;path=/';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

async function expectPaused() {
  await expect(v2Request({ path: protectedPath })).rejects.toMatchObject({ status: 403 });
  expect(calls(protectedPath).length).toBe(0);
  expect(calls(networkPath).length).toBe(0);
}

it.each(['stored', 'missing'])('adopts one early refresh under StrictMode and waits for network proof, %s facility', async source => {
  if (source === 'stored') {
    window.__HMS_RUNTIME_CONFIG__.defaultFacilityCode = 'OTHER';
    storedUser();
  } else {
    setAuthValue('user', JSON.stringify({ id: actor, role: 'old-role' }));
  }
  expect(beginBootRefresh()).toBe(true);
  expect(beginBootRefresh()).toBe(false);
  expect(calls(refreshPath).length).toBe(1);
  const options = calls(refreshPath)[0][1];
  expect(options.method).toBe('POST');
  expect(options.credentials).toBe('include');
  const headers = new Headers(options.headers);
  expect(headers.has('Authorization')).toBe(false);
  expect(headers.has('X-HMS-CSRF')).toBe(true);
  expect(headers.has('X-Facility-Code')).toBe(false);
  await expectPaused();

  mount();
  await waitFor(() => expect(auth?.loading).toBe(true));
  expect(auth.user).toBeNull();
  expect(auth.getAccessToken()).toBeNull();
  await expectPaused();

  await act(async () => refresh.resolve(json(clockToken())));
  await waitFor(() => expect(calls(networkPath).length).toBeGreaterThan(0));
  expect(auth.sessionReady).toBe(true);
  expect(auth.user.role).not.toBe('old-role');
  expect(calls(protectedPath).length).toBe(0);
  await act(async () => network.resolve());
  await screen.findByText('Clinics loaded');
  expect(calls(refreshPath).length).toBe(1);
  expect(getAuthValue('user')).not.toContain('auth_clock');
});

it.each(['doctor', 'nurse'])('publishes the assigned %s on refresh despite identical clinical and admin grants', async role => {
  storedUser();
  const next = clockToken();
  const permissions = ['admin.staff.manage', 'clinical_documentation.view', 'clinical_documentation.manage', 'patient.demographics.view'];
  Object.assign(next.user, { role, permissions, features: ['admin', 'patients', 'encounters'] });
  expect(beginBootRefresh()).toBe(true);
  mount();
  await act(async () => refresh.resolve(json(next)));
  await waitFor(() => expect(auth?.sessionReady).toBe(true));
  expect(auth.user.role).toBe(role);
  expect(auth.user.adminAccess.capabilities).toEqual(permissions);
  expect(auth.user.accessContext.permissions).toEqual(permissions);
  await act(async () => network.resolve());
  await screen.findByText('Clinics loaded');
  expect(calls(refreshPath)).toHaveLength(1);
});

it('adopts a response that beat React without resetting the original elapsed-time budget', async () => {
  storedUser();
  const hint = getAuthValue('user');
  let tick = 100;
  vi.spyOn(performance, 'now').mockImplementation(() => tick);
  expect(beginBootRefresh()).toBe(true);
  const response = json(clockToken());
  await act(async () => refresh.resolve(response));
  expect(response.bodyUsed).toBe(true);
  tick += 20_000;
  expect(getAuthValue('user')).toBe(hint);
  await expectPaused();
  mount();
  await waitFor(() => expect(auth?.sessionReady).toBe(true));
  const { remaining } = auth.getSessionBudget();
  expect(remaining).toBeGreaterThan(0);
  expect(remaining).toBeLessThanOrEqual(580_000);
  expect(calls(refreshPath).length).toBe(1);
});

it('discards a successful refresh when another tab signed out before React mounted', async () => {
  storedUser();
  expect(beginBootRefresh()).toBe(true);
  removeAuthValue('user');
  mount();
  await waitFor(() => expect(auth?.loading).toBe(true));
  await act(async () => refresh.resolve(json(clockToken())));
  await waitFor(() => expect(auth.loading).toBe(false));
  expect(auth.user).toBeNull();
  expect(auth.getAccessToken()).toBeNull();
  expect(getAuthValue('user')).toBeNull();
  expect(calls(refreshPath).length).toBe(1);
  await expectPaused();
});

it('does not sign out a newer stored account when the old refresh returns 401', async () => {
  storedUser();
  expect(beginBootRefresh()).toBe(true);
  mount();
  await waitFor(() => expect(auth?.loading).toBe(true));
  localStorage.setItem('hms_v1_session_boundary', 'different-session');
  const replacement = JSON.stringify({ facilityCode: 'HMS' });
  setAuthValue('user', replacement);
  await act(async () => refresh.resolve(failure('unauthorized', 401)));
  await waitFor(() => expect(auth.loading).toBe(false));
  expect(auth.user).toBeNull();
  expect(auth.getAccessToken()).toBeNull();
  expect(getAuthValue('user')).toBe(replacement);
  expect(calls(logoutPath).length).toBe(0);
  expect(calls(refreshPath).length).toBe(1);
  await expectPaused();
});

it.each(['sign out', 'facility change', 'unmount'])('discards a late successful response after %s', async change => {
  storedUser();
  const hint = getAuthValue('user');
  expect(beginBootRefresh()).toBe(true);
  const view = mount();
  await waitFor(() => expect(auth?.loading).toBe(true));
  if (change === 'unmount') view.unmount();
  if (change === 'sign out') await act(async () => { await auth.logout(true); });
  const replacement = JSON.stringify({ facilityCode: 'OTHER' });
  if (change === 'facility change') setAuthValue('user', replacement);
  await act(async () => refresh.resolve(json(clockToken())));
  expect(auth.user).toBeNull();
  expect(auth.getAccessToken()).toBeNull();
  expect(getAuthValue('user')).toBe(change === 'sign out' ? null : change === 'facility change' ? replacement : hint);
  if (change !== 'unmount') expect(auth.loading).toBe(false);
  expect(calls(networkPath).length).toBe(0);
  expect(calls(refreshPath).length).toBe(1);
});

it.each(['unavailable', 'invalid clock'])('keeps a failed early refresh closed without a second POST, %s', async reason => {
  storedUser();
  expect(beginBootRefresh()).toBe(true);
  const value = clockToken();
  delete value.user.auth_security.auth_clock;
  await act(async () => refresh.resolve(reason === 'invalid clock' ? json(value) : failure('unavailable', 503)));
  mount();
  await waitFor(() => expect(auth?.loading).toBe(false));
  expect(auth.user).toBeNull();
  expect(auth.sessionReady).toBe(false);
  await expectPaused();
  expect(calls(refreshPath).length).toBe(1);
});

it.each(['explicit', 'click'])('stays signed out on reload when server retirement fails during %s logout', async source => {
  storedUser();
  expect(beginBootRefresh()).toBe(true);
  const view = mount();
  await act(async () => {
    refresh.resolve(json(clockToken()));
    network.resolve();
  });
  await screen.findByText('Clinics loaded');
  logoutReply = () => failure('unavailable', 503);
  await act(async () => { await auth.logout(source === 'click' ? new MouseEvent('click') : undefined); });
  expect(calls(logoutPath).length).toBe(1);
  expect(getAuthValue('user')).toBeNull();
  expect(document.cookie.includes('hms_v2_csrf=')).toBe(true);

  // Reload the provider and transport while preserving browser storage and cookies.
  view.unmount();
  __resetV2ApiClientForTests();
  fetch.mockClear();
  refresh = deferred();
  refresh.resolve(json(clockToken()));
  expect(beginBootRefresh()).toBe(false);
  mount();
  await waitFor(() => expect(auth?.loading).toBe(false));
  expect(auth.user).toBeNull();
  expect(auth.getAccessToken()).toBeNull();
  expect(calls(refreshPath).length).toBe(0);
  await expectPaused();
});

it.each(['no csrf', 'malformed metadata', 'csrf cookie only'])('skips speculative refresh with %s', reason => {
  if (reason === 'no csrf') {
    storedUser();
    document.cookie = 'hms_v2_csrf=;max-age=0;path=/';
  } else if (reason === 'malformed metadata') {
    localStorage.setItem('hms_v1_auth_user', 'invalid');
  }
  expect(beginBootRefresh()).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});


it.each(['storage', 'pageshow', 'focus'])('revokes a previous workspace on %s without retiring the replacement session', async event => {
  storedUser();
  expect(beginBootRefresh()).toBe(true);
  mount();
  await act(async () => {
    refresh.resolve(json(clockToken()));
    network.resolve();
  });
  await screen.findByText('Clinics loaded');
  const key = 'hms_v1_session_boundary';
  const hint = getAuthValue('user');
  localStorage.setItem(key, 'other-workspace');
  await act(async () => {
    window.dispatchEvent(event === 'storage' ? new StorageEvent(event, { key }) : new Event(event));
  });
  expect(auth.user).toBeNull();
  expect(auth.getAccessToken()).toBeNull();
  expect(getAuthValue('user')).toBe(hint);
  expect(calls(logoutPath)).toHaveLength(0);
  expect(calls(refreshPath)).toHaveLength(1);
  expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
});
