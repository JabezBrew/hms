import { webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { ModeledReadOnlyModeProvider as ReadOnlyModeProvider } from '@/tests/networkClockModel';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { bindModeledNetworkGuard as bindNetworkAccessGuard } from '@/tests/networkClockModel';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { activateWriteUncertainty } from '@/lib/api/v2/writeUncertainty';
import OrganizationDirectoryPage from '../OrganizationDirectoryPage';
import { organizationApi, OrganizationUnconfirmedError } from '../api';
import { inputDigest } from '../model';
import { actor, actorId, facilityId, unit, otherId, envelope } from './fixtures';
const runtime = window.__HMS_RUNTIME_CONFIG__;
let user, client, current, mode, writes, queries, readOnly, finish, detailMode;
function bind() { const transport = getV2ClientScopeKey(), authority = authorizationIdentity(user), principal = { id: actorId, facility_id: facilityId, active_profile: 'hospital' }; bindNetworkAccessGuard({ transportScope: transport, authorityScope: authority, principal }).update({ confirmed: true, decision: { access_allowed: true, read_only: readOnly, classification: 'onsite', policy_version: 1 } }); activateWriteUncertainty(principal, { authority, transport }); }
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto); __resetV2ApiClientForTests(); window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' }; user = structuredClone(actor); readOnly = false; mode = 'ready'; detailMode = 'ready'; current = structuredClone(unit); writes = []; queries = []; finish = null;
  configureV2ApiClient({ getAccessToken: () => 'SYNTHETIC-ORGANIZATION-WORKFLOW', getFacilityCode: () => 'QA', canRefreshSession: () => false }); bind(); client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: 2 } } });
  vi.spyOn(organizationApi, 'list').mockImplementation(async query => { queries.push(query); if (mode === 'denied') throw Object.assign(new Error('Current directory unavailable'), { status: 403 }); if (query.cursor) return envelope([{ ...current, id: otherId, code: 'SECOND-PAGE', name: 'Synthetic unit beyond first hundred' }]); return envelope([current], 'synthetic-cursor-page-2'); });
  vi.spyOn(organizationApi, 'get').mockImplementation(async id => { if (detailMode === 'denied') throw Object.assign(new Error('Current unit unavailable'), { status: 403 }); if (detailMode === 'pending') return new Promise(resolve => { finish = () => resolve(structuredClone(current)); }); return structuredClone(id === unit.id ? current : { ...unit, id: otherId, name: unit.parent_unit_name }); });
  vi.spyOn(organizationApi, 'write').mockImplementation(async command => { writes.push(structuredClone(command)); if (mode === 'lost') throw new OrganizationUnconfirmedError(); if (mode === 'pending') return new Promise(resolve => { finish = () => resolve({ unit: current, changed: true }); }); if (mode === 'conflict') throw Object.assign(new Error('Conflict'), { status: 409, data: { error: { code: 'organization_unit_version_conflict' } } }); const input = command.input; current = { ...current, name: input.action === 'rename' ? input.name : current.name, is_active: input.action === 'retire' ? false : input.action === 'reactivate' ? true : current.is_active, version: current.version + 1 }; return { client_request_id: input.client_request_id, input_digest: await inputDigest(input), reviewed_input: input, recorded_by_user_id: actorId, unit: current, changed: true, recorded_at: unit.updated_at }; });
  vi.spyOn(organizationApi, 'recover').mockRejectedValue(Object.assign(new Error('Original result absent'), { status: 404 }));
});
afterEach(async () => { cleanup(); await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); client.clear(); vi.restoreAllMocks(); __resetV2ApiClientForTests(); vi.unstubAllGlobals(); window.__HMS_RUNTIME_CONFIG__ = runtime; });
function mount() { const tree = () => <QueryClientProvider client={client}><AuthContext.Provider value={{ user }}><ReadOnlyModeProvider network={{ confirmed: true, decision: { access_allowed: true, read_only: readOnly, classification: 'onsite', policy_version: 1 } }}><MemoryRouter><OrganizationDirectoryPage /></MemoryRouter></ReadOnlyModeProvider></AuthContext.Provider></QueryClientProvider>; const view = render(tree()); return { update() { view.rerender(tree()); } }; }
async function openRename(ev) { await ev.click(await screen.findByRole('button', { name: 'Rename ' + unit.name })); fireEvent.change(screen.getByLabelText('Unit name'), { target: { value: 'Synthetic reviewed new name' } }); }
async function review(ev) { await ev.click(screen.getByRole('button', { name: 'Refresh and review change' })); await ev.click(await screen.findByLabelText('I reviewed this exact organization change')); }
it('browses with real authority despite a false privileged-write hint, no admin role and no mount mutation', async () => { mount(); await screen.findByText(unit.name); expect(screen.getByText(unit.parent_unit_name)).toBeInTheDocument(); expect(screen.queryByText('No parent unit')).not.toBeInTheDocument(); expect(writes).toHaveLength(0); expect(queries[0]).toEqual({ limit: 25, is_active: true }); });
it('reaches both actions from the directory grid by keyboard and opens retirement review without writing', async () => {
  mount();
  const keyboard = userEvent.setup();
  const grid = await screen.findByRole('grid', { name: 'Organization units' });
  expect(within(grid).getByRole('rowheader', { name: new RegExp(unit.name) })).toBeInTheDocument();

  screen.getByRole('combobox', { name: 'Status' }).focus();
  await keyboard.tab();
  expect(grid).toContainElement(document.activeElement);
  await keyboard.keyboard('{ArrowRight>4/}');
  expect(within(grid).getByRole('button', { name: 'Rename ' + unit.name })).toHaveFocus();
  await keyboard.keyboard('{ArrowRight}');
  expect(within(grid).getByRole('button', { name: 'Retire ' + unit.name })).toHaveFocus();
  await keyboard.keyboard('{Enter}');

  expect(await screen.findByRole('dialog', { name: 'Retire organization unit' })).toBeInTheDocument();
  expect(writes).toHaveLength(0);
});
it.each(['capability', 'feature'])('guards actual %s before any directory request', missing => { if (missing === 'capability') user.adminAccess.capabilities = []; else user.accessContext.features = []; user.role = 'admin'; mount(); expect(screen.getByText('Organization administration unavailable')).toBeInTheDocument(); expect(queries).toHaveLength(0); });
it('keeps cursor pages instead of building a truncated organization tree and resets cursor on filters', async () => { mount(); const ev = userEvent.setup(); await screen.findByText(unit.name); await ev.click(screen.getByRole('button', { name: 'Next' })); await screen.findByText('Synthetic unit beyond first hundred'); expect(queries.at(-1).cursor).toBe('synthetic-cursor-page-2'); fireEvent.keyDown(screen.getByRole('combobox', { name: 'Status' }), { key: 'ArrowDown' }); await ev.click(screen.getByRole('option', { name: 'Inactive' })); await screen.findByText(unit.name); expect(queries.at(-1)).toEqual({ limit: 25, is_active: false }); });
it('requires a fresh exact version and a separate confirmation, with only rename fields', async () => { current.version = 4; mount(); const ev = userEvent.setup(); await openRename(ev); expect(screen.queryByLabelText('Permanent code')).not.toBeInTheDocument(); expect(writes).toHaveLength(0); await review(ev); expect(writes).toHaveLength(0); await ev.click(screen.getByRole('button', { name: 'Confirm reviewed change' })); await screen.findByText('Original change confirmed'); expect(writes[0].input).toEqual({ action: 'rename', client_request_id: expect.any(String), unit_id: unit.id, expected_version: 4, name: 'Synthetic reviewed new name' }); });
it('clears unsent consent when edited or when a later directory refresh is observed', async () => { mount(); const ev = userEvent.setup(); await openRename(ev); await review(ev); fireEvent.change(screen.getByLabelText('Unit name'), { target: { value: 'Synthetic further edit' } }); expect(screen.queryByLabelText('I reviewed this exact organization change')).not.toBeInTheDocument(); await review(ev); await act(async () => { await client.invalidateQueries(); }); await waitFor(() => expect(screen.queryByLabelText('I reviewed this exact organization change')).not.toBeInTheDocument()); expect(writes).toHaveLength(0); });
it('retains unknown exact intent across ordinary close, pagination and missing original result', async () => { mount(); const ev = userEvent.setup(); await openRename(ev); await review(ev); mode = 'lost'; await ev.click(screen.getByRole('button', { name: 'Confirm reviewed change' })); await screen.findByText('Change needs reconciliation'); const original = writes[0].input; await ev.click(screen.getByRole('button', { name: 'Close review', exact: true })); await ev.click(screen.getByRole('button', { name: 'Next' })); await screen.findByText('Synthetic unit beyond first hundred'); await ev.click(screen.getByRole('button', { name: 'Review pending change' })); await ev.click(screen.getByRole('button', { name: 'Check original result' })); await screen.findByText(/A missing result does not authorize/); mode = 'ready'; await ev.click(screen.getByRole('button', { name: 'Retry unchanged reviewed change' })); await screen.findByText('Original change confirmed'); expect(writes).toHaveLength(2); expect(writes[1].input).toEqual(original); });
it('conceals protected review copies on a current403 and does not revive them on retry', async () => { mount(); const ev = userEvent.setup(); await openRename(ev); await review(ev); mode = 'denied'; await act(async () => { await client.invalidateQueries(); }); await screen.findByText('Organization administration unavailable'); expect(screen.queryByDisplayValue('Synthetic reviewed new name')).not.toBeInTheDocument(); mode = 'ready'; await ev.click(screen.getByRole('button', { name: 'Retry' })); await screen.findByText(unit.name); expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(writes).toHaveLength(0); });
it.each(['permission', 'feature'])('suppresses a pending save after a %s scope A→B→A', async change => { const view = mount(); const ev = userEvent.setup(); await openRename(ev); await review(ev); mode = 'pending'; await ev.click(screen.getByRole('button', { name: 'Confirm reviewed change' })); await waitFor(() => expect(finish).toBeTypeOf('function')); const original = structuredClone(user); if (change === 'permission') user.accessContext.permission_version = 2; else user.accessContext.features = []; bind(); view.update(); user = original; bind(); view.update(); await act(async () => finish()); expect(screen.queryByText('Original change confirmed')).not.toBeInTheDocument(); expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(writes).toHaveLength(1); });
it('suppresses a review after a source403 without exposing its former draft', async () => { mount(); const ev = userEvent.setup(); await openRename(ev); detailMode = 'denied'; await ev.click(screen.getByRole('button', { name: 'Refresh and review change' })); await screen.findByText('Organization administration unavailable'); expect(screen.queryByDisplayValue('Synthetic reviewed new name')).not.toBeInTheDocument(); expect(writes).toHaveLength(0); });
it('requires fresh review after a definite version conflict', async () => { mount(); const ev = userEvent.setup(); await openRename(ev); await review(ev); mode = 'conflict'; await ev.click(screen.getByRole('button', { name: 'Confirm reviewed change' })); await screen.findByText(/This unit changed after your review/); expect(screen.queryByLabelText('I reviewed this exact organization change')).not.toBeInTheDocument(); });
it('shows truthful unavailable staffing relationships and explicit reactivation blockers', async () => { current.is_active = false; mount(); const ev = userEvent.setup(); await ev.click(await screen.findByRole('button', { name: 'Reactivate ' + unit.name })); await review(ev); expect(screen.getByText(/Recorded child units, positions or scoped permissions/)).toBeInTheDocument(); expect(screen.getByText(/Staff membership, leadership assignments/)).toBeInTheDocument(); expect(screen.queryByRole('button', { name: /Add member/ })).not.toBeInTheDocument(); });
it('blocks writes on a read-only network transition while preserving directory browsing', async () => {
  const view = mount();
  const writableGrid = await screen.findByRole('grid', { name: 'Organization units' });
  expect(within(writableGrid).getByRole('button', { name: 'Rename ' + unit.name })).toBeEnabled();
  expect(within(writableGrid).getByRole('button', { name: 'Retire ' + unit.name })).toBeEnabled();

  act(() => {
    readOnly = true;
    bind();
    view.update();
  });

  await screen.findByText('Directory is read-only');
  const readOnlyGrid = await screen.findByRole('grid', { name: 'Organization units' });
  expect(screen.getByRole('button', { name: 'Create unit' })).toBeDisabled();
  expect(within(readOnlyGrid).getByRole('button', { name: 'Rename ' + unit.name })).toBeDisabled();
  expect(within(readOnlyGrid).getByRole('button', { name: 'Retire ' + unit.name })).toBeDisabled();
  expect(writes).toHaveLength(0);
});
it('does not fabricate a successful empty membership list', async () => { mount(); await screen.findByText(unit.name); expect(screen.getByText(/are not available in this directory/)).toBeInTheDocument(); expect(screen.queryByText('No members')).not.toBeInTheDocument(); });
it('requires explicit create type and parent choice, supports no-parent creation without unsupported fields', async () => {
  mount(); const ev = userEvent.setup(); await ev.click(await screen.findByRole('button', { name: 'Create unit' }));
  expect(screen.queryByLabelText(/Description/)).not.toBeInTheDocument(); expect(screen.queryByLabelText(/Membership/)).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Unit name'), { target: { value: 'Synthetic new leaf' } }); fireEvent.change(screen.getByLabelText('Permanent code'), { target: { value: 'SYNTHETIC_NEW' } });
  await ev.click(screen.getByRole('button', { name: 'Refresh and review change' })); await screen.findByText('Choose an explicit unit type and parent choice.'); expect(writes).toHaveLength(0);
  expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveFocus();
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Permanent unit type' }), { key: 'ArrowDown' }); await ev.click(screen.getByRole('option', { name: 'Service' })); await ev.click(screen.getByRole('radio', { name: 'No parent unit' }));
  await ev.click(screen.getByRole('button', { name: 'Refresh and review change' }));
  const acknowledge = await screen.findByLabelText('I reviewed this exact organization change');
  expect(document.activeElement).toContainElement(acknowledge);
  await ev.tab();
  expect(acknowledge).toHaveFocus();
  await ev.keyboard(' ');
  await ev.click(screen.getByRole('button', { name: 'Confirm reviewed change' }));
  await screen.findByText('Original change confirmed');
  expect(writes[0].input).toEqual({ action: 'create', client_request_id: expect.any(String), code: 'SYNTHETIC_NEW', name: 'Synthetic new leaf', unit_type: 'service', parent_unit_id: null });
});
it('rejects a pending exact detail after authority A→B→A without reviving unsent consent', async () => {
  const view = mount(); const ev = userEvent.setup(); await openRename(ev); detailMode = 'pending'; await ev.click(screen.getByRole('button', { name: 'Refresh and review change' })); await waitFor(() => expect(finish).toBeTypeOf('function'));
  const original = structuredClone(user); user.accessContext.permission_version = 2; bind(); view.update(); user = original; bind(); view.update();
  await act(async () => finish()); expect(screen.queryByLabelText('I reviewed this exact organization change')).not.toBeInTheDocument(); expect(screen.queryByDisplayValue('Synthetic reviewed new name')).not.toBeInTheDocument(); expect(writes).toHaveLength(0);
});
it.each([false, true])('a pending preparation digest observes later directory refresh=%s', async refreshed => {
  mount(); const ev = userEvent.setup(); await openRename(ev); const original = crypto.subtle.digest.bind(crypto.subtle); let release, enter, intercept = true;
  const paused = new Promise(resolve => { release = resolve; }), began = new Promise(resolve => { enter = resolve; });
  const spy = vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (algorithm, bytes) => { const text = new TextDecoder().decode(bytes); if (intercept && text.startsWith('{"action":"rename"')) { intercept = false; enter(); await paused; } return original(algorithm, bytes); });
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Refresh and review change' })); await began;
    if (refreshed) { current = { ...current, version: 2 }; await act(async () => { await client.invalidateQueries(); await new Promise(resolve => setTimeout(resolve, 0)); }); }
    await act(async () => { release(); });
    if (refreshed) await waitFor(() => expect(screen.queryByLabelText('I reviewed this exact organization change')).not.toBeInTheDocument());
    else expect(await screen.findByLabelText('I reviewed this exact organization change')).toBeInTheDocument();
    expect(writes).toHaveLength(0);
  } finally { release(); spy.mockRestore(); }
});
it.each([false,true])('same-millisecond source refresh changed=%s cannot reuse pending review', async changed => {
  vi.spyOn(Date,'now').mockReturnValue(1900000000000); mount(); const ev=userEvent.setup(); await openRename(ev);
  const original=crypto.subtle.digest.bind(crypto.subtle);let release,enter,intercept=true;const paused=new Promise(resolve=>{release=resolve;}),began=new Promise(resolve=>{enter=resolve;});
  const spy=vi.spyOn(crypto.subtle,'digest').mockImplementation(async(algorithm,bytes)=>{if(intercept&&new TextDecoder().decode(bytes).startsWith('{"action":"rename"')){intercept=false;enter();await paused;}return original(algorithm,bytes);});
  try{fireEvent.click(screen.getByRole('button',{name:'Refresh and review change'}));await began;if(changed){current={...current,version:2};await act(async()=>{await client.invalidateQueries();await new Promise(resolve=>setTimeout(resolve,0));});}await act(async()=>{release();});if(changed)await waitFor(()=>expect(screen.queryByLabelText('I reviewed this exact organization change')).not.toBeInTheDocument());else expect(await screen.findByLabelText('I reviewed this exact organization change')).toBeInTheDocument();expect(writes).toHaveLength(0);}finally{release();spy.mockRestore();}
});
