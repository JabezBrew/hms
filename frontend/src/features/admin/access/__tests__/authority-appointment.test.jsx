import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { configureV2ApiClient, __resetV2ApiClientForTests } from '@/lib/api/v2/client';
import { bindServerClock } from '@/shared/lib/serverClock';
import { clockObservation, clockToken, databaseNow } from '@/features/auth/__tests__/clock-fixtures';
import { keyId } from '@/features/auth/__tests__/fixtures';
import AccessGrantsPage from '../AccessGrantsPage';

const seams = vi.hoisted(() => ({ network: null }));
vi.mock('@/contexts/ReadOnlyModeContext', () => ({ useReadOnlyMode: () => seams.network }));

const actor = {
  id: 'actor', email: 'synthetic@example.com', facilityCode: 'HMS',
  accessContext: { facility_id: 'facility', active_profile: 'hospital', session_version: 1, permission_version: 2,
    features: ['admin'], auth_security: { passkey_enrolled: true } },
  adminAccess: { capabilities: ['admin.authority.manage'] },
};
const unitId = '7f1f187c-10de-4aae-a442-142db1d508cd';
const positionId = 'da456439-21fd-44ed-9b3f-a83f0dbd00d0';
const userId = '78281317-20ed-41c4-9b4d-dedf159c7181';
const appointmentId = '9c6f72ed-a3a2-4553-bede-fd6293da86b3';
const startsAt = '2026-12-14T07:30:00.000Z';
const endsAt = '2027-01-02T07:30:00.000Z';
const position = { id: positionId, code: 'LEAD', title: 'Shift lead', org_unit_id: unitId, org_unit_name: 'Synthetic Unit', status: 'active' };
const staff = { user_id: userId, display_name: 'Synthetic Worker' };
const unit = { id: unitId, name: position.org_unit_name, type: 'department', unit_type: 'department', version: 1,
  code: 'SYNTHETIC', is_active: true, parent_unit_id: null, parent_unit_name: null, created_at: startsAt, updated_at: startsAt };
const expectedInput = { user_id: userId, position_id: positionId, appointment_type: 'acting', starts_at: startsAt, ends_at: endsAt };
const saved = { id: appointmentId, ...expectedInput, status: 'active', created_at: startsAt,
  position_title: position.title, user_display_name: staff.display_name };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const paged = (data, cursor = null) => ({ data, page: { limit: 25, has_next: Boolean(cursor), next_cursor: cursor } });

const originalRuntime = window.__HMS_RUNTIME_CONFIG__;
let client;
let reauthenticate;
let credentials;
let result;
let freshUnit;
let refreshFailure;
let proofAvailable;
let passwordFresh;
beforeEach(() => {
  __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
  const token = clockToken().access_token;
  configureV2ApiClient({ getAccessToken: () => token, getFacilityCode: () => 'HMS' });
  seams.network = { networkConfirmed: true, canRead: true, isReadOnly: false };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const assurance = { method: 'passkey', credential_id: 'synthetic-credential', expires_at: '2026-12-14T08:00:00Z' };
  bindServerClock(assurance, { remaining: () => 30_000 });
  credentials = { ...actor, accessContext: { ...actor.accessContext,
    auth_security: { passkey_enrolled: true, privileged_actions_allowed: true, session_assurance: assurance } } };
  reauthenticate = vi.fn(async () => credentials);
  result = json({ data: saved });
  freshUnit = unit;
  refreshFailure = false;
  proofAvailable = true;
  passwordFresh = true;
  let wrote = false;
  vi.stubGlobal('fetch', vi.fn(async (url, request) => {
    const { pathname, searchParams } = new URL(url);
    if (request.method === 'POST' && pathname.endsWith('/authority-appointments')) { wrote = true; return result; }
    if (pathname.endsWith('/access-grants')) return wrote && refreshFailure ? json({}, 500) : json(paged([]));
    if (pathname.endsWith('/auth/assurance')) return json({ data: {
      password_verified_at: new Date(databaseNow - 60_000).toISOString(),
      password_fresh_until: new Date(databaseNow + (passwordFresh ? 60_000 : -1000)).toISOString(),
      assurance: proofAvailable ? { method: 'passkey', credential_id: keyId, verified_at: new Date(databaseNow).toISOString(),
        expires_at: new Date(databaseNow + 90_000).toISOString() } : { method: null, credential_id: null, verified_at: null, expires_at: null },
      auth_clock: clockObservation(),
    } });
    if (pathname.endsWith('/positions')) {
      return searchParams.get('cursor') === 'second-page' ? json(paged([position]))
        : json(paged([{ ...position, status: 'inactive' }], 'second-page'));
    }
    if (pathname.endsWith('/authority-appointments/eligible-staff')) {
      return json(paged(!searchParams.has('user_id') || searchParams.get('user_id') === userId ? [staff] : []));
    }
    if (pathname.endsWith(`/org-units/${unitId}`)) return json({ data: freshUnit });
    throw new Error(`Unexpected path ${pathname}`);
  }));
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = originalRuntime;
  __resetV2ApiClientForTests();
});

function show(current = actor) {
  return render(<AuthContext.Provider value={{ user: current, reauthenticate, sessionReady: true }}>
    <QueryClientProvider client={client}><MemoryRouter><main tabIndex={-1}><AccessGrantsPage /></main></MemoryRouter></QueryClientProvider>
  </AuthContext.Provider>);
}
const writes = () => fetch.mock.calls.filter(([, request]) => request.method === 'POST');
async function reviewAppointment() {
  show();
  await screen.findByText('No access grants on this page');
  fireEvent.click(await screen.findByRole('button', { name: 'New authority appointment' }));
  await screen.findByText('No active positions on this page.');
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Positions pages' })).getByRole('button', { name: 'Next' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Select Shift lead (LEAD)' }));
  fireEvent.click(await screen.findByRole('button', { name: `Select Synthetic Worker, staff reference ${userId}` }));
  fireEvent.change(screen.getByLabelText('Appointment type'), { target: { value: ' acting ' } });
  fireEvent.change(screen.getByLabelText('Start (UTC)'), { target: { value: '2026-12-14T07:30' } });
  fireEvent.change(screen.getByLabelText('End (UTC)'), { target: { value: '2027-01-02T07:30' } });
  fireEvent.click(screen.getByRole('button', { name: 'Review appointment' }));
  expect(within(screen.getByRole('dialog')).getByText('Synthetic Unit', { exact: true })).toBeInTheDocument();
  expect(writes()).toHaveLength(0);
}
function confirmAppointment() {
  fireEvent.click(screen.getByRole('button', { name: 'Create appointment' }));
}
function confirmCredentials() {
  fireEvent.change(screen.getByLabelText('Current password'), { target: { value: 'synthetic password' } });
  fireEvent.click(screen.getByRole('button', { name: 'Confirm credentials' }));
}

it('limits creation and lookup to Admin feature, authority management and a writable connection', async () => {
  let view = show({ ...actor, adminAccess: { capabilities: ['admin.staff.manage'] } });
  await screen.findByText('Access administration unavailable');
  expect(screen.queryByRole('button', { name: 'New authority appointment' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Confirm appointment credentials' })).not.toBeInTheDocument();
  view.unmount();
  view = show({ ...actor, accessContext: { ...actor.accessContext, features: [] } });
  expect(screen.queryByRole('button', { name: 'New authority appointment' })).not.toBeInTheDocument();
  view.unmount();
  seams.network = { ...seams.network, isReadOnly: true };
  show();
  expect(screen.getByRole('button', { name: 'Confirm appointment credentials' })).toBeDisabled();
  expect(fetch.mock.calls.every(([url]) => new URL(url).pathname.endsWith('/access-grants'))).toBe(true);
});

it('reviews the native position and staff, rechecks the exact source and posts only the reviewed DTO', async () => {
  await reviewAppointment();
  refreshFailure = true;
  confirmAppointment();
  await screen.findByText('Authority appointment saved');
  await screen.findByText('The appointment is saved. Refresh the grant list when it is available.');
  expect(reauthenticate).not.toHaveBeenCalled();
  const paths = fetch.mock.calls.map(([url]) => new URL(url).pathname);
  expect(paths.filter(path => path.endsWith('/auth/assurance'))).toHaveLength(2);
  expect(paths.lastIndexOf('/api/v2/auth/assurance')).toBeLessThan(paths.lastIndexOf('/api/v2/admin/authority-appointments/eligible-staff'));
  const [url, request] = writes()[0];
  expect(new URL(url).pathname).toBe('/api/v2/admin/authority-appointments');
  expect(JSON.parse(request.body)).toEqual(expectedInput);
  expect(writes()).toHaveLength(1);
  expect(fetch.mock.calls.some(([requestUrl]) => new URL(requestUrl).pathname.endsWith(`/org-units/${unitId}`))).toBe(true);
  expect(fetch.mock.calls.some(([requestUrl]) => {
    const parsed = new URL(requestUrl);
    return parsed.pathname.endsWith('/authority-appointments/eligible-staff') && parsed.searchParams.get('user_id') === userId;
  })).toBe(true);
  expect(fetch.mock.calls.some(([requestUrl]) => new URL(requestUrl).pathname.startsWith('/api/v2/admin/staff'))).toBe(false);
  expect(fetch.mock.calls.some(([requestUrl]) => {
    const parsed = new URL(requestUrl);
    return parsed.pathname.endsWith('/authority-appointments/eligible-staff') && !parsed.searchParams.has('user_id')
      && parsed.searchParams.get('limit') === '25';
  })).toBe(true);
  expect(client.getMutationCache().getAll()).toEqual([]);
  expect(JSON.stringify(client.getQueryCache().getAll())).not.toContain('synthetic password');
});

it('confirms credentials before opening the appointment draft and sends no write automatically', async () => {
  proofAvailable = false;
  reauthenticate.mockImplementationOnce(async () => { proofAvailable = true; return credentials; });
  show();
  await screen.findByText('No access grants on this page');
  expect(screen.queryByRole('button', { name: 'New authority appointment' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm appointment credentials' }));
  confirmCredentials();
  await screen.findByRole('button', { name: 'New authority appointment' });
  expect(reauthenticate).toHaveBeenCalledWith(actor.email, 'synthetic password', 'HMS', { signal: expect.any(AbortSignal) });
  expect(writes()).toHaveLength(0);
  expect(fetch.mock.calls.some(([url]) => /\/(positions|eligible-staff)$/.test(new URL(url).pathname))).toBe(false);
  expect(JSON.stringify(client.getQueryCache().getAll())).not.toContain('synthetic password');
});

it.each([
  ['changed facility', credentials => ({ ...credentials, facilityCode: 'OTHER' })],
  ['missing fresh passkey', credentials => ({ ...credentials, accessContext: { ...credentials.accessContext,
    auth_security: { passkey_enrolled: true, privileged_actions_allowed: true } } })],
])('refuses credential confirmation when there is a %s', async (_case, change) => {
  proofAvailable = false;
  credentials = change(credentials);
  show();
  await screen.findByText('No access grants on this page');
  fireEvent.click(screen.getByRole('button', { name: 'Confirm appointment credentials' }));
  confirmCredentials();
  await screen.findByText('Current appointment credentials could not be confirmed.');
  expect(writes()).toHaveLength(0);
  expect(screen.getByLabelText('Current password')).toHaveValue('');
});

it('refuses creation if the server-side password proof expires while the review is open', async () => {
  await reviewAppointment();
  passwordFresh = false;
  confirmAppointment();
  await screen.findByText(/current verification expired/i);
  expect(writes()).toHaveLength(0);
  expect(fetch.mock.calls.some(([url]) => new URL(url).pathname.endsWith(`/org-units/${unitId}`))).toBe(false);
  fireEvent.click(screen.getByText('Close', { selector: 'button' }));
  expect(reauthenticate).not.toHaveBeenCalled();
});

it('keeps a retired source unit from being submitted after credential confirmation', async () => {
  await reviewAppointment();
  freshUnit = { ...unit, is_active: false };
  confirmAppointment();
  await screen.findByText(/source organization unit changed/);
  expect(writes()).toHaveLength(0);
});

it.each([
  ['an uncorrelated success', () => json({ data: { ...saved, position_id: userId } })],
  ['a typed unconfirmed write', () => json({ error: { code: 'authority_appointment_create_write_unconfirmed' } }, 409)],
])('preserves unconfirmed status for %s and offers grant review', async (_case, response) => {
  await reviewAppointment();
  result = response();
  confirmAppointment();
  await screen.findByText('Appointment status unknown');
  expect(writes()).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Create appointment' })).not.toBeInTheDocument();
  expect(screen.queryByText('Authority appointment saved')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Review authority appointments' }));
  await screen.findByText('No access grants on this page');
  expect(fetch.mock.calls.some(([url]) => new URL(url).searchParams.get('kind') === 'authority_appointment')).toBe(true);
  expect(writes()).toHaveLength(1);
});
