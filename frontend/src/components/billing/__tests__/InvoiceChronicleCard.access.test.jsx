// Real card, usePatientInvoices, query keys, billing adapter and V2 request path.
// Auth/fetch facts and the explicit finite network-clock model are unit inputs.
// The modeled wrapper preserves the real provider flags; this is not native proof.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import InvoiceChronicleCard from '../InvoiceChronicleCard';
import { AuthContext } from '@/lib/auth/AuthContext';
import { BreadcrumbProvider } from '@/components/layout/PageBreadcrumb';
import { failure, json, networkDecision, token as sessionToken } from '@/features/auth/__tests__/fixtures';
import { NetworkAccessBoundary } from '@/features/settings/network/NetworkAccessBoundary';
import { ModeledReadOnlyModeProvider } from '@/tests/networkClockModel';
import { adaptV2AuthTokenResponse } from '@/lib/api/auth';
import { providerUser } from '@/features/auth/providerUser';
import * as authorizationScopes from '@/shared/lib/authorizationScope';
import { billingApi } from '@/features/billing/api';
import { billingKeys } from '@/features/billing/hooks';
import { configureV2ApiClient, __resetV2ApiClientForTests } from '@/lib/api/v2/client';

const patientId = '28282828-0000-4000-8000-000000000001';
const actorId = '28282828-0000-4000-8000-000000000002';
const facilityId = '28282828-0000-4000-8000-000000000003';
const originalRuntime = window.__HMS_RUNTIME_CONFIG__;
const originalFetch = globalThis.fetch;
let client;
let token;
let facility;

function user(extra = {}) {
  return providerUser(adaptV2AuthTokenResponse({ data: {
    access_token: token, expires_in_seconds: 600,
    user: { id: actorId, email: 'synthetic-invoice@example.invalid', display_name: 'Synthetic invoice actor',
      facility_id: facilityId, facility_code: 'SYNTHETIC', active_profile: 'hospital',
      permissions: ['patient.demographics.view', 'billing.view'], features: ['patients', 'billing'],
      patient_visibility: ['demographics'], session_version: 1, permission_version: 1, auth_security: null, ...extra },
  } }), 'SYNTHETIC');
}
function auth(actor = user(), extra = {}) {
  return { user: actor, sessionReady: true, getAccessToken: () => token, getSessionBudget: () => ({ remaining: 60000, localRemaining: 60000, checking: false }), ...extra };
}
const readable = { confirmed: true, decision: { access_allowed: true, read_only: true, classification: 'onsite', mode: 'readonly', policy_version: 1 } };
const row = (number = 'SYNTHETIC-OLD', target = patientId) => ({ id: '28282828-0000-4000-8000-000000000004', patient_id: target,
  invoice_number: number, status: 'paid', currency: 'GHS', gross_amount_minor: 5000, paid_amount_minor: 5000,
  balance_minor: 0, issued_at: '2026-11-04T08:00:00Z' });
const response = (number, target = patientId) => new Response(JSON.stringify({ data: [row(number, target)], page: { limit: 25, has_next: false, next_cursor: null }, meta: {} }),
  { status: 200, headers: { 'content-type': 'application/json' } });
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function tree(value = auth(), selected = patientId, network = readable) {
  return <QueryClientProvider client={client}><AuthContext.Provider value={value}><ModeledReadOnlyModeProvider network={network}>
    <MemoryRouter><InvoiceChronicleCard patientId={selected} /></MemoryRouter>
  </ModeledReadOnlyModeProvider></AuthContext.Provider></QueryClientProvider>;
}
function assertNoInvoice() {
  expect(screen.queryByText(/SYNTHETIC-(?:OLD|OTHER|NEW)/)).not.toBeInTheDocument();
  expect(screen.queryByText('No billing history')).not.toBeInTheDocument();
  expect(screen.queryByText('Total Billed')).not.toBeInTheDocument();
}
beforeEach(() => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
  __resetV2ApiClientForTests(); token = 'synthetic-current-invoice-token'; facility = 'SYNTHETIC';
  configureV2ApiClient({ getAccessToken: () => token, getFacilityCode: () => facility });
  // Fresh cached values would suppress refetch if observer isolation were lost.
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } } });
  globalThis.fetch = vi.fn().mockImplementation(() => Promise.resolve(response('SYNTHETIC-OLD')));
});
afterEach(() => {
  cleanup(); client.clear(); __resetV2ApiClientForTests(); vi.restoreAllMocks();
  globalThis.fetch = originalFetch; window.__HMS_RUNTIME_CONFIG__ = originalRuntime;
});

it.each([
  ['Billing feature absent', () => auth(user({ features: ['patients'] }))],
  ['Billing read capability absent', () => auth(user({ permissions: ['patient.demographics.view'] }))],
  ['manage does not imply read', () => auth(user({ permissions: ['patient.demographics.view', 'billing.manage'] }))],
  ['near-match read capability', () => auth(user({ permissions: ['patient.demographics.view', 'billing.view_all'] }))],
  ['demographics visibility absent', () => auth(user({ patient_visibility: ['full_clinical'] }))],
  ['demographics capability absent', () => auth(user({ permissions: ['billing.view'] }))],
  ['session not ready', () => auth(user(), { sessionReady: false })],
  ['session checking', () => auth(user(), { getSessionBudget: () => ({ remaining: 60000, localRemaining: 60000, checking: true }) })],
  ['session expired', () => auth(user(), { getSessionBudget: () => ({ remaining: 0, localRemaining: 60000 }) })],
  ['local activity expired', () => auth(user(), { getSessionBudget: () => ({ remaining: 60000, localRemaining: 0 }) })],
  ['invalid session budget', () => auth(user(), { getSessionBudget: () => ({ remaining: Infinity, localRemaining: 60000 }) })],
  ['actor absent', () => auth(null)],
])('sends no invoice request and hides retained values when %s', async (_label, current) => {
  client.setQueryData(billingKeys.patientInvoices(patientId, {}), [{ invoice_number: 'SYNTHETIC-OLD', total_amount: 50 }]);
  render(tree(current()));
  await act(async () => {});
  expect(globalThis.fetch).not.toHaveBeenCalled(); assertNoInvoice();
});

it('uses the actual bounded patient invoice adapter without transmitting observer or authorization fields', async () => {
  render(tree()); await screen.findByText('SYNTHETIC-OLD');
  expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  const [url, request] = globalThis.fetch.mock.calls[0];
  expect(url).toBe('http://localhost:8080/api/v2/billing/invoices/search');
  expect(request.method).toBe('POST');
  expect(JSON.parse(request.body)).toEqual({ limit: 25, patient_id: patientId });
  expect(request.headers).toMatchObject({ Authorization: `Bearer ${token}`, 'X-Facility-Code': facility });
  expect(request.signal).toBeInstanceOf(AbortSignal);
  const keys = JSON.stringify(client.getQueryCache().getAll().map(query => query.queryKey));
  for (const privateValue of [patientId, actorId, facilityId, token, 'synthetic-invoice@example.invalid']) expect(keys).not.toContain(privateValue);
});

it.each(['feature', 'capability', 'visibility', 'session', 'network'])('conceals an already rendered invoice immediately on %s loss', async loss => {
  const view = render(tree()); await screen.findByText('SYNTHETIC-OLD');
  let next = auth(); let network = readable;
  if (loss === 'feature') next = auth(user({ features: ['patients'] }));
  if (loss === 'capability') next = auth(user({ permissions: ['patient.demographics.view'] }));
  if (loss === 'visibility') next = auth(user({ patient_visibility: [] }));
  if (loss === 'session') next = auth(user(), { sessionReady: false });
  if (loss === 'network') network = { confirmed: false };
  view.rerender(tree(next, patientId, network));
  assertNoInvoice(); await act(async () => {});
  expect(globalThis.fetch).toHaveBeenCalledTimes(1);
});

it.each([
  ['actor', { id: '28282828-0000-4000-8000-000000000005' }],
  ['facility', { facility_id: '28282828-0000-4000-8000-000000000006' }],
  ['profile', { active_profile: 'clinic' }],
  ['permission version', { permission_version: 2 }],
  ['visibility scope', { patient_visibility: ['demographics', 'full_clinical'] }],
])('requires a new actual read and masks earlier data after %s changes', async (_label, change) => {
  const view = render(tree()); await screen.findByText('SYNTHETIC-OLD');
  const pending = deferred(); globalThis.fetch.mockImplementationOnce(() => pending.promise);
  view.rerender(tree(auth(user(change)))); assertNoInvoice();
  await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
  await act(async () => pending.resolve(response('SYNTHETIC-NEW')));
  await screen.findByText('SYNTHETIC-NEW'); expect(screen.queryByText('SYNTHETIC-OLD')).not.toBeInTheDocument();
});

it('does not reuse the first observer cache on an actor A to B to A return', async () => {
  const first = auth(); const view = render(tree(first)); await screen.findByText('SYNTHETIC-OLD');
  globalThis.fetch.mockImplementationOnce(() => Promise.resolve(response('SYNTHETIC-OTHER')));
  view.rerender(tree(auth(user({ id: '28282828-0000-4000-8000-000000000005' }))));
  await screen.findByText('SYNTHETIC-OTHER');
  const pending = deferred(); globalThis.fetch.mockImplementationOnce(() => pending.promise);
  view.rerender(tree(first)); assertNoInvoice();
  await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(3));
  await act(async () => pending.resolve(response('SYNTHETIC-NEW'))); await screen.findByText('SYNTHETIC-NEW');
});

it('waits for a new read when the same authorized card remounts', async () => {
  const view = render(tree()); await screen.findByText('SYNTHETIC-OLD'); view.unmount();
  const pending = deferred(); globalThis.fetch.mockImplementationOnce(() => pending.promise);
  render(tree()); assertNoInvoice(); await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
  await act(async () => pending.resolve(response('SYNTHETIC-NEW'))); await screen.findByText('SYNTHETIC-NEW');
});

it('hides prior invoices during a token-scope rotation', async () => {
  render(tree()); await screen.findByText('SYNTHETIC-OLD');
  const pending = deferred(); globalThis.fetch.mockImplementationOnce(() => pending.promise);
  act(() => { token = 'synthetic-rotated-invoice-token'; configureV2ApiClient({ getAccessToken: () => token }); });
  assertNoInvoice(); await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
  await act(async () => pending.resolve(response('SYNTHETIC-NEW'))); await screen.findByText('SYNTHETIC-NEW');
});

it('isolates a changed patient and discards an earlier target response', async () => {
  const earlier = deferred(); globalThis.fetch.mockImplementationOnce(() => earlier.promise);
  const view = render(tree()); await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(1));
  const nextPatient = '28282828-0000-4000-8000-000000000007';
  globalThis.fetch.mockImplementationOnce(() => Promise.resolve(response('SYNTHETIC-NEW', nextPatient)));
  view.rerender(tree(auth(), nextPatient)); assertNoInvoice(); await screen.findByText('SYNTHETIC-NEW');
  expect(JSON.parse(globalThis.fetch.mock.calls[1][1].body)).toEqual({ limit: 25, patient_id: nextPatient });
  expect(globalThis.fetch.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => earlier.resolve(response('SYNTHETIC-OLD')));
  expect(screen.queryByText('SYNTHETIC-OLD')).not.toBeInTheDocument(); expect(screen.getByText('SYNTHETIC-NEW')).toBeInTheDocument();
});

it('keeps a fresh server denial authoritative instead of showing an earlier cache', async () => {
  const view = render(tree()); await screen.findByText('SYNTHETIC-OLD'); view.unmount();
  globalThis.fetch.mockImplementationOnce(() => Promise.resolve(new Response(JSON.stringify({ error: { code: 'permission_denied', message: 'Invoice access denied.' } }),
    { status: 403, headers: { 'content-type': 'application/json' } })));
  render(tree()); assertNoInvoice();
  await waitFor(() => expect(client.getQueryCache().getAll().some(query => query.state.status === 'error')).toBe(true));
  assertNoInvoice(); expect(globalThis.fetch).toHaveBeenCalledTimes(2);
});

it.each(['invalidate', 'expiry', 'session', 'patient'])('stops the invoice denial loop across actual network rechecks and recovers on %s', async recovery => {
  let now = performance.now();
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  token = sessionToken(null, { id: actorId, facility_id: facilityId }).access_token;
  let networks = 0, searches = 0, permitted = false;
  globalThis.fetch.mockImplementation(async (url, request) => {
    const path = new URL(url).pathname;
    if (path === '/api/v2/auth/network-access') {
      networks += 1;
      return json(networkDecision(token));
    }
    if (path !== '/api/v2/billing/invoices/search') throw new Error('Unexpected operation');
    searches += 1;
    // Bound the negative control even if the regression returns.
    return permitted ? response('SYNTHETIC-NEW', JSON.parse(request.body).patient_id)
      : failure('permission_denied', searches <= 3 ? 403 : 503);
  });
  const mount = (target = patientId) => render(
    <QueryClientProvider client={client}><AuthContext.Provider value={auth()}>
      <MemoryRouter><HelmetProvider><BreadcrumbProvider><NetworkAccessBoundary>
        <InvoiceChronicleCard patientId={target} />
      </NetworkAccessBoundary></BreadcrumbProvider></HelmetProvider></MemoryRouter>
    </AuthContext.Provider></QueryClientProvider>,
  );
  const denied = () => client.getQueryCache().findAll({ queryKey: billingKeys.invoices(), type: 'active' })
    .some(query => query.state.error?.message === 'The billing summary is unavailable.');
  const first = mount();
  await waitFor(() => expect(denied()).toBe(true));
  expect(networks).toBe(2);
  expect(searches).toBe(1);
  assertNoInvoice();
  first.unmount();
  const next = mount();
  await waitFor(() => expect(denied()).toBe(true));
  expect(searches).toBe(1);
  assertNoInvoice();
  const marker = JSON.stringify(client.getQueryData(billingKeys.chronicleInvoiceDenial()));
  for (const value of [token, patientId, actorId, facilityId]) expect(marker).not.toContain(value);
  permitted = true;
  if (recovery === 'invalidate') {
    await act(async () => client.invalidateQueries({ queryKey: billingKeys.invoices() }));
  } else {
    next.unmount();
    if (recovery === 'expiry') now += 15_001;
    if (recovery === 'session') {
      token = sessionToken(null, { id: actorId, facility_id: facilityId, session_version: 2 }).access_token;
      configureV2ApiClient({ getAccessToken: () => token });
    }
    mount(recovery === 'patient' ? '28282828-0000-4000-8000-000000000007' : patientId);
  }
  await screen.findByText('SYNTHETIC-NEW');
  expect(searches).toBe(2);
});

it('preserves the legacy hook call without requiring Rust-only authority metadata', async () => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' };
  const legacy = vi.spyOn(billingApi, 'getPatientInvoices').mockResolvedValue([{ ...row(), total_amount: 50, balance_due: 0 }]);
  render(tree(auth({ user_type: 'doctor' }, { sessionReady: false, getSessionBudget: undefined })));
  await screen.findByText('SYNTHETIC-OLD');
  expect(legacy).toHaveBeenCalledWith(patientId, {}, { signal: expect.any(AbortSignal) });
  expect(globalThis.fetch).not.toHaveBeenCalled();
});


it('rotates the exact owner observer even when the opaque request-scope seam deliberately collides', async () => {
  // Deliberate UNIT key collision only; no auth, hook, client, guard or response
  // admission is mocked. Actual actor facts remain distinct and authoritative.
  vi.spyOn(authorizationScopes, 'requestAuthorizationScope').mockReturnValue('synthetic-injected-opaque-scope-collision');
  const view = render(tree()); await screen.findByText('SYNTHETIC-OLD');
  const pending = deferred(); globalThis.fetch.mockImplementationOnce(() => pending.promise);
  view.rerender(tree(auth(user({ id: '28282828-0000-4000-8000-000000000005' }))));
  assertNoInvoice(); await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));
  await act(async () => pending.resolve(response('SYNTHETIC-NEW')));
  await screen.findByText('SYNTHETIC-NEW'); expect(screen.queryByText('SYNTHETIC-OLD')).not.toBeInTheDocument();
});
