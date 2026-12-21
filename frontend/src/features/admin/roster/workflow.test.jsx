import { webcrypto } from 'node:crypto';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { BreadcrumbProvider } from '@/components/layout/PageBreadcrumb';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { activateWriteUncertainty, getWriteUncertaintySnapshot, WRITE_UNCERTAINTY_KEY } from '@/lib/api/v2/writeUncertainty';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { bindModeledNetworkGuard, ModeledReadOnlyModeProvider } from '@/tests/networkClockModel';
import RosterWorkspace from './RosterWorkspace';
import { rosterApi } from './api';
import { rosterPaths } from './access';

const id = number => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const prefix = '/api/v2/admin/department-rosters';
const runtime = window.__HMS_RUNTIME_CONFIG__;
const unit = { id: id(3), name: 'Synthetic ward department', can_view: true, can_manage: true };
const duty = { id: id(4), name: 'Ward rounds', department_id: unit.id, code: 'WARD', category: 'ward' };
const clinician = { id: id(5), display_name: 'Synthetic roster practitioner' };
const replacement = { id: id(6), display_name: 'Synthetic replacement' };
const start = '2026-12-07T22:00:00.000Z';
const end = '2026-12-08T04:00:00.000Z';
const now = '2026-12-08T00:00:00.000Z';
const principal = { id: id(1), facility_id: id(2), active_profile: 'hospital' };
let client, user, readOnly, decision, denyUnits, invalidReceipt, entries, writes, requests, saved;

const object = data => new Response(JSON.stringify({ data }), { headers: { 'content-type': 'application/json' } });
const page = (rows, cursor) => new Response(JSON.stringify({ data: rows, page: { has_next: Boolean(cursor), next_cursor: cursor ?? null } }), { headers: { 'content-type': 'application/json' } });
const error = status => new Response(JSON.stringify({ error: { code: 'synthetic_roster_error' } }), { status, headers: { 'content-type': 'application/json' } });

function fixture(raw, init) {
  const url = new URL(raw);
  const suffix = url.pathname.slice(prefix.length);
  const body = init.body ? JSON.parse(init.body) : undefined;
  requests.push({ url, method: init.method, signal: init.signal });
  if (suffix === '/units') return denyUnits ? error(403) : page([unit]);
  if (!suffix.startsWith(`/${unit.id}/`)) return error(404);
  const target = suffix.slice(`/${unit.id}/`.length);
  if (init.method === 'GET') {
    if (target === 'duty-types') return page([duty]);
    if (target === 'practitioners') return page([clinician, replacement]);
    if (target === 'teams' || target === 'memberships') return page([]);
    if (target === 'entries') return page(entries);
    if (target === 'on-duty') return page(entries.filter(row => row.status === 'published'));
    if (target.startsWith('commands/')) return saved?.client_request_id === target.split('/')[1] ? object(saved) : error(404);
    return error(404);
  }
  writes.push({ path: url.pathname, body });
  let result;
  if (target === 'duty-types') {
    result = { action: 'create_duty_type', duty_type: { ...duty, id: id(8), code: body.code, name: body.name, category: body.category } };
  } else if (target === 'teams') {
    result = { action: 'create_team', team: { id: id(16), department_id: unit.id, name: body.name, code: body.code } };
  } else if (target === 'entries') {
    const entry = { id: id(7), department_id: unit.id, duty_type_id: body.duty_type_id, duty_type_name: duty.name,
      duty_type_category: duty.category, practitioner_id: body.practitioner_id, practitioner_name: clinician.display_name,
      starts_at: body.starts_at, ends_at: body.ends_at, status: 'draft', published_at: null, version: 1, source: 'manual' };
    entries = [entry];
    result = { action: 'create_entry', entry };
  } else if (target === 'publish') {
    entries = entries.map(row => ({ ...row, status: 'published', published_at: now, version: row.version + 1 }));
    result = { action: 'publish', entries };
  } else if (target === `entries/${id(7)}/override`) {
    entries = entries.map(row => ({ ...row, practitioner_id: replacement.id, practitioner_name: replacement.display_name, source: 'override', version: row.version + 1 }));
    result = { action: 'override_entry', entry: entries[0] };
  } else return error(404);
  saved = { client_request_id: body.client_request_id, department_id: unit.id, recorded_at: now, result };
  return object(invalidReceipt ? { ...saved, department_id: id(11) } : saved);
}

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', vi.fn(fixture));
  __resetV2ApiClientForTests();
  window.localStorage.removeItem(WRITE_UNCERTAINTY_KEY);
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
  user = { id: principal.id, role: 'staff', adminAccess: { capabilities: [] }, accessContext: { ...principal, permission_version: 1, features: ['department_rosters'] } };
  decision = { access_allowed: true, read_only: false, classification: 'onsite', policy_version: 1 };
  readOnly = false; denyUnits = false; invalidReceipt = false; entries = []; writes = []; requests = []; saved = null;
  configureV2ApiClient({ getAccessToken: () => 'SYNTHETIC-ROSTER-WORKFLOW', getFacilityCode: () => 'QA', canRefreshSession: () => false });
  const transport = getV2ClientScopeKey();
  const authority = authorizationIdentity(user);
  bindModeledNetworkGuard({ transportScope: transport, authorityScope: authority, principal }).update({ confirmed: true, decision });
  activateWriteUncertainty(principal, { authority, transport });
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: 2 } } });
});

afterEach(() => {
  cleanup();
  client.clear();
  activateWriteUncertainty(null);
  window.localStorage.removeItem(WRITE_UNCERTAINTY_KEY);
  __resetV2ApiClientForTests();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

function mount(mode) {
  return render(<MemoryRouter initialEntries={[rosterPaths[mode]]}><HelmetProvider><BreadcrumbProvider><QueryClientProvider client={client}><AuthContext.Provider value={{ user, isAuthenticated: true }}>
    <ModeledReadOnlyModeProvider network={{ confirmed: true, decision: { ...decision, read_only: readOnly } }}>
      <Routes>
        {Object.entries(rosterPaths).map(([key, path]) => <Route key={key} path={path} element={<RosterWorkspace mode={key} />} />)}
      </Routes>
    </ModeledReadOnlyModeProvider>
  </AuthContext.Provider></QueryClientProvider></BreadcrumbProvider></HelmetProvider></MemoryRouter>);
}

async function openUnit(events, mode) {
  mount(mode);
  await events.selectOptions(await screen.findByRole('combobox', { name: 'Department' }), unit.id);
  await events.click(screen.getByRole('button', { name: 'Open department' }));
}

async function confirm(events, dialog) {
  await events.click(within(await screen.findByRole('dialog', { name: dialog })).getByRole('button', { name: 'Confirm roster change' }));
  await screen.findByText('Roster change saved.');
  await events.click(within(screen.getByRole('dialog', { name: dialog })).getByRole('button', { name: 'Done' }));
}

it('fails closed without the roster feature, including for an admin role', () => {
  user.role = 'admin'; user.accessContext.features = [];
  mount('builder');
  expect(screen.getByText('Department rosters unavailable')).toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
});

it('uses current manage-unit proof without a flat grant, and creates a reviewed duty type', async () => {
  const events = userEvent.setup();
  await openUnit(events, 'setup');
  await screen.findByRole('grid', { name: 'Duty types' });
  await events.type(screen.getByLabelText('Duty name'), 'Synthetic clinic rounds');
  await events.type(screen.getByLabelText('Duty code'), 'clinic_rounds');
  await events.click(screen.getByRole('button', { name: 'Review new duty type' }));
  expect(writes).toHaveLength(0);
  await events.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Back' }));
  expect(screen.getByLabelText('Duty name')).toHaveValue('Synthetic clinic rounds');
  expect(screen.getByLabelText('Duty code')).toHaveValue('clinic_rounds');
  await events.click(screen.getByRole('button', { name: 'Review new duty type' }));
  await confirm(events, 'Review duty type');
  expect(screen.getByLabelText('Duty name')).toHaveValue('');
  expect(screen.getByLabelText('Duty code')).toHaveValue('');
  expect(screen.getByRole('button', { name: 'Review new duty type' })).toBeDisabled();
  expect(requests[0].url.searchParams.get('purpose')).toBe('manage');
  expect(writes).toEqual([{ path: `${prefix}/${unit.id}/duty-types`, body: { name: 'Synthetic clinic rounds', code: 'CLINIC_ROUNDS', category: 'clinic', client_request_id: expect.any(String) } }]);
});

it('resets only the submitted team form and leaves a pending duty draft intact', async () => {
  const events = userEvent.setup();
  await openUnit(events, 'setup');
  await screen.findByRole('grid', { name: 'Duty types' });
  await events.type(screen.getByLabelText('Duty name'), 'On call');
  await events.click(screen.getByText('Teams and effective membership'));
  await events.type(await screen.findByLabelText('Team name'), 'Clinic');
  await events.type(screen.getByLabelText('Team code'), 'team_a');
  await events.click(screen.getByRole('button', { name: 'Review new team' }));
  await confirm(events, 'Review named team');
  expect(screen.getByLabelText('Team name')).toHaveValue('');
  expect(screen.getByLabelText('Team code')).toHaveValue('');
  expect(screen.getByLabelText('Duty name')).toHaveValue('On call');
  expect(writes).toHaveLength(1);
});

it('retains the selected department from a later builder page after rechecking setup access', async () => {
  const events = userEvent.setup();
  vi.mocked(fetch).mockImplementation((raw, init) => {
    const url = new URL(raw);
    if (url.pathname.endsWith('/units') && !url.searchParams.has('cursor')) {
      return page([{ ...unit, id: id(30), name: 'First department' }], 'next-department-page');
    }
    return fixture(raw, init);
  });
  mount('builder');
  await events.click(await screen.findByRole('button', { name: 'Next page' }));
  await events.selectOptions(await screen.findByRole('combobox', { name: 'Department' }), unit.id);
  await events.click(screen.getByRole('button', { name: 'Open department' }));
  await events.click(await screen.findByRole('link', { name: 'Roster setup' }));
  await screen.findByLabelText('Duty name');
  expect(screen.getByRole('heading', { name: unit.name })).toBeInTheDocument();
  expect(requests.filter(({ url }) => url.pathname.endsWith('/units')
    && url.searchParams.get('cursor') === 'next-department-page')).toHaveLength(2);
  await events.click(screen.getByRole('button', { name: 'Change department' }));
  await events.click(screen.getByRole('button', { name: 'Previous page' }));
  expect(await screen.findByRole('option', { name: 'First department' })).toBeInTheDocument();
});

it('does not open a remembered department when the destination loses access', async () => {
  const events = userEvent.setup();
  await openUnit(events, 'builder');
  const link = await screen.findByRole('link', { name: 'Roster setup' });
  expect(link).toHaveAttribute('href', rosterPaths.setup);
  denyUnits = true;
  const startIndex = requests.length;
  await events.click(link);
  expect(await screen.findByText('Roster access unavailable')).toBeInTheDocument();
  expect(requests.slice(startIndex).map(({ url }) => url.pathname)).toEqual([`${prefix}/units`]);
  expect(screen.queryByLabelText('Duty name')).not.toBeInTheDocument();
});

it('creates an overnight draft and publishes only the exact selected version', async () => {
  const events = userEvent.setup();
  await openUnit(events, 'builder');
  fireEvent.change(screen.getByLabelText('From date (UTC)'), { target: { value: '2026-12-07' } });
  fireEvent.change(screen.getByLabelText('Through date (UTC)'), { target: { value: '2026-12-08' } });
  await events.click(screen.getByRole('button', { name: 'Show roster shifts' }));
  await events.selectOptions(await screen.findByRole('combobox', { name: 'Duty type' }), duty.id);
  await events.selectOptions(await screen.findByRole('combobox', { name: 'Practitioner' }), clinician.id);
  fireEvent.change(screen.getByLabelText('Shift starts (UTC)'), { target: { value: start.slice(0, 16) } });
  fireEvent.change(screen.getByLabelText('Shift ends (UTC)'), { target: { value: end.slice(0, 16) } });
  await events.click(screen.getByRole('button', { name: 'Review draft shift' }));
  expect(writes).toHaveLength(0);
  await confirm(events, 'Review draft shift');
  const draftSelection = await screen.findByRole('checkbox', { name: `Select ${clinician.display_name} for publication` });
  expect(draftSelection).toBeEnabled();
  await events.click(draftSelection);
  expect(draftSelection).toBeChecked();
  await events.click(screen.getByRole('button', { name: 'Review publication (1)' }));
  expect(writes).toHaveLength(1);
  await confirm(events, 'Review publication');
  expect(writes[0].body).toMatchObject({ duty_type_id: duty.id, practitioner_id: clinician.id, starts_at: start, ends_at: end });
  expect(writes[1]).toMatchObject({ path: `${prefix}/${unit.id}/publish`, body: { entries: [{ id: id(7), version: 1 }], client_request_id: expect.any(String) } });
  const query = requests.find(request => request.url.pathname.endsWith('/entries') && request.url.searchParams.get('from')?.startsWith('2026-12-07'));
  expect(query.url.searchParams.get('include_drafts')).toBe('true');
  expect(query.url.searchParams.get('to')).toBe('2026-12-09T00:00:00.000Z');

  await events.click(await screen.findByRole('button', { name: 'Change coverage' }));
  await events.selectOptions(await screen.findByRole('combobox', { name: 'Practitioner' }), replacement.id);
  await events.type(screen.getByLabelText('Coverage change reason'), 'Synthetic coverage change');
  await events.click(screen.getByRole('button', { name: 'Review coverage change' }));
  expect(writes).toHaveLength(2);
  await confirm(events, 'Review coverage change');
  expect(writes[2]).toMatchObject({ path: `${prefix}/${unit.id}/entries/${id(7)}/override`, body: { expected_version: 2,
    practitioner_id: replacement.id, reason: 'Synthetic coverage change', client_request_id: expect.any(String) } });
});

it('shows only covering published duties on a read-only connection using the view audience', async () => {
  const published = { id: id(7), department_id: unit.id, duty_type_id: duty.id, duty_type_name: duty.name, duty_type_category: 'ward',
    practitioner_id: clinician.id, practitioner_name: clinician.display_name, starts_at: start, ends_at: end,
    status: 'published', published_at: now, version: 2, source: 'manual' };
  entries = [published, { ...published, id: id(9), practitioner_name: 'Synthetic draft', status: 'draft', published_at: null, version: 1 }];
  readOnly = true;
  const events = userEvent.setup();
  await openUnit(events, 'duty');
  fireEvent.change(screen.getByLabelText('On duty at (UTC)'), { target: { value: now.slice(0, 16) } });
  await events.click(screen.getByRole('button', { name: 'Show published duty' }));
  const board = await screen.findByRole('grid', { name: 'Published shifts on duty' });
  expect(within(board).getByText(clinician.display_name)).toBeInTheDocument();
  expect(screen.queryByText('Synthetic draft')).not.toBeInTheDocument();
  expect(requests[0].url.searchParams.get('purpose')).toBe('view');
  expect(requests.some(({ url }) => url.pathname.endsWith('/on-duty') && url.searchParams.get('at') === now)).toBe(true);
  expect(requests.some(({ url }) => url.pathname.endsWith('/entries'))).toBe(false);
  expect(writes).toHaveLength(0);
});

it('starts no other roster request after a current manager-unit denial', async () => {
  denyUnits = true;
  mount('builder');
  expect(await screen.findByText('Roster access unavailable')).toBeInTheDocument();
  expect(requests).toHaveLength(1);
  expect(writes).toHaveLength(0);
});

it('requires an exact original result to review a malformed write receipt', async () => {
  invalidReceipt = true;
  const command = { action: 'create_duty_type', departmentId: unit.id, body: { client_request_id: id(12), name: duty.name, code: duty.code, category: duty.category } };
  await expect(rosterApi.write(command)).rejects.toMatchObject({ status: 0 });
  await waitFor(() => expect(getWriteUncertaintySnapshot().entries).toHaveLength(1));
  await rosterApi.dutyTypes(unit.id, {});
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(false);
  await expect(rosterApi.receipt(unit.id, command.body.client_request_id, undefined, command)).resolves.toMatchObject({ client_request_id: id(12) });
  expect(getWriteUncertaintySnapshot().entries[0].reviewed).toBe(true);
  expect(writes).toHaveLength(1);
});

it('keeps focus on the department picker until opening and restores focus when changing departments', async () => {
  const events = userEvent.setup();
  mount('setup');
  const picker = await screen.findByRole('combobox', { name: 'Department' });
  await events.selectOptions(picker, unit.id);
  expect(picker).toHaveFocus();
  expect(screen.queryByRole('heading', { name: unit.name })).not.toBeInTheDocument();
  await events.tab();
  expect(screen.getByRole('button', { name: 'Open department' })).toHaveFocus();
  await events.keyboard('{Enter}');
  expect(await screen.findByRole('heading', { name: unit.name })).toHaveFocus();
  await events.tab();
  expect(screen.getByRole('button', { name: 'Change department' })).toHaveFocus();
  await events.keyboard('{Enter}');
  expect(await screen.findByRole('combobox', { name: 'Department' })).toHaveFocus();
});
