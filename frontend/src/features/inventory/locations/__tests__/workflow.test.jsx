import { webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { ModeledReadOnlyModeProvider as ReadOnlyModeProvider } from '@/tests/networkClockModel';
import { ReadOnlyModeProvider as ActualReadOnlyModeProvider } from '@/contexts/ReadOnlyModeContext';
import { bindNetworkAccessGuard as bindActualNetworkAccessGuard, networkClockCurrent } from '@/lib/api/v2/networkAccessGuard';
import { isCurrentReadDenial } from '@/lib/api/v2/readDenials';
import { networkApi } from '@/features/settings/network/api';
import { clockToken, clockNetwork, issuerNow } from '@/features/auth/__tests__/clock-fixtures';
import { jwtFor, json as actualJson, failure as actualFailure } from '@/features/auth/__tests__/fixtures';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { bindModeledNetworkGuard as bindNetworkAccessGuard } from '@/tests/networkClockModel';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { activateWriteUncertainty } from '@/lib/api/v2/writeUncertainty';
import StorageLocationDirectoryPage from '../StorageLocationDirectoryPage';
import StorageLocationRoute from '../StorageLocationRoute';
import { storageLocationApi, StorageLocationUnconfirmedError } from '../api';
import { inputDigest } from '../model';
import { actor, actorId, facilityId, location, otherId, envelope } from './fixtures';
const legacyDirectory = vi.hoisted(() => vi.fn(() => { throw new Error('Legacy directory hook mounted in Rust route'); }));
vi.mock('@/features/inventory/hooks', () => ({ useStorageLocations: legacyDirectory }));
const runtime = window.__HMS_RUNTIME_CONFIG__;
let user, client, current, mode, writes, queries, readOnly, finish, detailMode, actualDetailCase, actualDecision;
const actualDetailGet = storageLocationApi.get;
function bind() { const transport = getV2ClientScopeKey(), authority = authorizationIdentity(user), principal = { id: actorId, facility_id: facilityId, active_profile: 'hospital' }; bindNetworkAccessGuard({ transportScope: transport, authorityScope: authority, principal }).update({ confirmed: true, decision: { access_allowed: true, read_only: readOnly, classification: 'onsite', policy_version: 1 } }); activateWriteUncertainty(principal, { authority, transport }); }
beforeEach(async ({ task }) => {
  actualDetailCase = task.name === 'suppresses a review after a source403 without exposing its former draft'; actualDecision = null;
  vi.stubGlobal('crypto', webcrypto); legacyDirectory.mockClear(); __resetV2ApiClientForTests(); window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' }; user = structuredClone(actor); readOnly = false; mode = 'ready'; detailMode = 'ready'; current = structuredClone(location); writes = []; queries = []; finish = null;
  configureV2ApiClient({ getAccessToken: () => 'SYNTHETIC-ORGANIZATION-WORKFLOW', getFacilityCode: () => 'QA', canRefreshSession: () => false }); bind(); client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: 2 } } });
  vi.spyOn(storageLocationApi, 'list').mockImplementation(async query => { queries.push(query); if (mode === 'denied') throw Object.assign(new Error('Current directory unavailable'), { status: 403 }); if (query.cursor) return envelope([{ ...current, id: otherId, code: 'SECOND-PAGE', name: 'Synthetic location beyond first hundred' }]); return envelope([current], 'synthetic-cursor-page-2'); });
  vi.spyOn(storageLocationApi, 'get').mockImplementation(async id => { if (detailMode === 'denied') throw Object.assign(new Error('Current unit unavailable'), { status: 403 }); if (detailMode === 'pending') return new Promise(resolve => { finish = () => resolve(structuredClone(current)); }); return structuredClone(id === location.id ? current : { ...location, id: otherId }); });
  vi.spyOn(storageLocationApi, 'write').mockImplementation(async command => { writes.push(structuredClone(command)); if (mode === 'lost') throw new StorageLocationUnconfirmedError(); if (mode === 'pending') return new Promise(resolve => { finish = () => resolve({ location: current, changed: true }); }); if (mode === 'conflict') throw Object.assign(new Error('Conflict'), { status: 409, data: { error: { code: 'storage_location_version_conflict' } } }); const input = command.input; current = { ...current, name: input.action === 'rename' ? input.name : current.name, is_active: input.action === 'retire' ? false : input.action === 'reactivate' ? true : current.is_active, version: current.version + 1 }; return { client_request_id: input.client_request_id, input_digest: await inputDigest(input), reviewed_input: input, recorded_by_user_id: actorId, location: current, changed: true, recorded_at: location.updated_at }; });
  vi.spyOn(storageLocationApi, 'recover').mockRejectedValue(Object.assign(new Error('Original result absent'), { status: 404 }));
  if (actualDetailCase) {
    const raw = clockToken({ ordinary: true });
    const bearer = jwtFor(raw, { sub: actorId, facility_id: facilityId, active_profile: 'hospital', permission_version: 1, iat: issuerNow / 1000, auth_time: issuerNow / 1000, exp: issuerNow / 1000 + 600 });
    configureV2ApiClient({ getAccessToken: () => bearer, getFacilityCode: () => 'QA', canRefreshSession: () => false });
    const live = bindActualNetworkAccessGuard({ transportScope: getV2ClientScopeKey(), authorityScope: authorizationIdentity(user), readOwnerValue: JSON.stringify(user), principal: { id: actorId, facility_id: facilityId, active_profile: 'hospital' } });
    let detailRequests = 0;
    vi.stubGlobal('fetch', vi.fn(async url => {
      if (new URL(url).pathname.endsWith('/auth/network-access')) return actualJson(clockNetwork());
      detailRequests++; return actualFailure('current_detail_denied', 403);
    }));
    actualDecision = await networkApi.current(); live.update({ confirmed: true, decision: actualDecision });
    storageLocationApi.get.mockImplementation(async (...args) => {
      expect(networkClockCurrent(actualDecision)).toBe(true);
      try { return await actualDetailGet(...args); } catch (error) {
        expect(detailRequests).toBe(1); expect(isCurrentReadDenial(error)).toBe(true); expect(networkClockCurrent(actualDecision)).toBe(false); throw error;
      }
    });
  }
});
afterEach(async () => { cleanup(); await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); client.clear(); vi.restoreAllMocks(); __resetV2ApiClientForTests(); vi.unstubAllGlobals(); window.__HMS_RUNTIME_CONFIG__ = runtime; });
function mount(route = false) { const Provider = actualDetailCase ? ActualReadOnlyModeProvider : ReadOnlyModeProvider; const Page = route ? StorageLocationRoute : StorageLocationDirectoryPage; const tree = () => <QueryClientProvider client={client}><AuthContext.Provider value={{ user }}><Provider network={{ confirmed: true, decision: actualDetailCase ? actualDecision : { access_allowed: true, read_only: readOnly, classification: 'onsite', policy_version: 1 } }}><MemoryRouter><Page /></MemoryRouter></Provider></AuthContext.Provider></QueryClientProvider>; const view = render(tree()); return { update() { view.rerender(tree()); } }; }
async function openRename(ev) { await ev.click(await screen.findByRole('button', { name: 'Rename ' + location.name })); fireEvent.change(screen.getByLabelText('Location name'), { target: { value: 'Synthetic reviewed new name' } }); }
async function review(ev) { await ev.click(screen.getByRole('button', { name: 'Refresh and review change' })); await ev.click(await screen.findByLabelText('I reviewed this exact storage-location change')); }
it('browses with real authority despite a false privileged-write hint, no admin role and no mount mutation', async () => { mount(); await screen.findByText(location.name); expect(screen.getByText('Store')).toBeInTheDocument(); expect(writes).toHaveLength(0); expect(queries[0]).toEqual({ limit: 25, is_active: true }); });
it.each(['capability', 'feature', 'demographics', 'visibility'])('guards actual %s before any directory request', missing => { if (missing === 'capability') user.adminAccess.capabilities = []; else if (missing === 'feature') user.accessContext.features = []; else if(missing === 'demographics') user.adminAccess.capabilities = ['inventory.view','inventory.manage']; else user.accessContext.patient_visibility = []; user.role = 'admin'; mount(); expect(screen.getByText('Storage location administration unavailable')).toBeInTheDocument(); expect(queries).toHaveLength(0); });
it('keeps cursor pages instead of building a truncated storage-location tree and resets cursor on filters', async () => { mount(); const ev = userEvent.setup(); await screen.findByText(location.name); await ev.click(screen.getByRole('button', { name: 'Next' })); await screen.findByText('Synthetic location beyond first hundred'); expect(queries.at(-1).cursor).toBe('synthetic-cursor-page-2'); fireEvent.keyDown(screen.getByRole('combobox', { name: 'Statuses' }), { key: 'ArrowDown' }); await ev.click(screen.getByRole('option', { name: 'Inactive' })); await screen.findByText(location.name); expect(queries.at(-1)).toEqual({ limit: 25, is_active: false }); });
it('requires a fresh exact version and a separate confirmation, with only rename fields', async () => { current.version = 4; mount(); const ev = userEvent.setup(); await openRename(ev); expect(screen.queryByLabelText('Permanent code')).not.toBeInTheDocument(); expect(writes).toHaveLength(0); await review(ev); expect(writes).toHaveLength(0); await ev.click(screen.getByRole('button', { name: 'Confirm reviewed change' })); await screen.findByText('Original change confirmed'); expect(writes[0].input).toEqual({ action: 'rename', client_request_id: expect.any(String), location_id: location.id, expected_version: 4, name: 'Synthetic reviewed new name' }); });
it('clears unsent consent when edited or when a later directory refresh is observed', async () => { mount(); const ev = userEvent.setup(); await openRename(ev); await review(ev); fireEvent.change(screen.getByLabelText('Location name'), { target: { value: 'Synthetic further edit' } }); expect(screen.queryByLabelText('I reviewed this exact storage-location change')).not.toBeInTheDocument(); await review(ev); await act(async () => { await client.invalidateQueries(); }); await waitFor(() => expect(screen.queryByLabelText('I reviewed this exact storage-location change')).not.toBeInTheDocument()); expect(writes).toHaveLength(0); });
it('retains unknown exact intent across ordinary close, pagination and missing original result', async () => { mount(); const ev = userEvent.setup(); await openRename(ev); await review(ev); mode = 'lost'; await ev.click(screen.getByRole('button', { name: 'Confirm reviewed change' })); await screen.findByText('Change needs reconciliation'); const original = writes[0].input; await ev.click(screen.getByRole('button', { name: 'Close review', exact: true })); await ev.click(screen.getByRole('button', { name: 'Next' })); await screen.findByText('Synthetic location beyond first hundred'); await ev.click(screen.getByRole('button', { name: 'Review pending change' })); await ev.click(screen.getByRole('button', { name: 'Check original result' })); await screen.findByText(/A missing result does not authorize/); mode = 'ready'; await ev.click(screen.getByRole('button', { name: 'Retry unchanged reviewed change' })); await screen.findByText('Original change confirmed'); expect(writes).toHaveLength(2); expect(writes[1].input).toEqual(original); });
it('conceals protected review copies on a current403 and does not revive them on retry', async () => { mount(); const ev = userEvent.setup(); await openRename(ev); await review(ev); mode = 'denied'; await act(async () => { await client.invalidateQueries(); }); await screen.findByText('Storage location administration unavailable'); expect(screen.queryByDisplayValue('Synthetic reviewed new name')).not.toBeInTheDocument(); mode = 'ready'; await ev.click(screen.getByRole('button', { name: 'Retry' })); await screen.findByText(location.name); expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(writes).toHaveLength(0); });
it.each(['permission', 'feature'])('suppresses a pending save after a %s scope A→B→A', async change => { const view = mount(); const ev = userEvent.setup(); await openRename(ev); await review(ev); mode = 'pending'; await ev.click(screen.getByRole('button', { name: 'Confirm reviewed change' })); await waitFor(() => expect(finish).toBeTypeOf('function')); const original = structuredClone(user); if (change === 'permission') user.accessContext.permission_version = 2; else user.accessContext.features = []; bind(); view.update(); user = original; bind(); view.update(); await act(async () => finish()); expect(screen.queryByText('Original change confirmed')).not.toBeInTheDocument(); expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(writes).toHaveLength(1); });
it('suppresses a review after a source403 without exposing its former draft', async () => { mount(); const ev = userEvent.setup(); await openRename(ev); detailMode = 'denied'; await ev.click(screen.getByRole('button', { name: 'Refresh and review change' })); await screen.findByText('Storage location administration unavailable'); expect(screen.queryByDisplayValue('Synthetic reviewed new name')).not.toBeInTheDocument(); expect(writes).toHaveLength(0); });
it('requires fresh review after a definite version conflict', async () => { mount(); const ev = userEvent.setup(); await openRename(ev); await review(ev); mode = 'conflict'; await ev.click(screen.getByRole('button', { name: 'Confirm reviewed change' })); await screen.findByText(/This location changed after your review/); expect(screen.queryByLabelText('I reviewed this exact storage-location change')).not.toBeInTheDocument(); });
it('explains unused-only retirement and reactivation without promising used closeout', async () => { current.is_active = false; mount(); const ev = userEvent.setup(); await ev.click(await screen.findByRole('button', { name: 'Reactivate ' + location.name })); await review(ev); expect(screen.getByText(/Recorded stock or operational history, including zero-balance and completed records/)).toBeInTheDocument(); expect(screen.getByText(/Names can be corrected even when a location has been used/)).toBeInTheDocument(); });
it('blocks writes in current read-only network mode while preserving directory browsing', async () => { readOnly = true; bind(); mount(); await screen.findByText(location.name); expect(screen.getByRole('button', { name: 'Create location' })).toBeDisabled(); expect(screen.getByText('Directory is read-only')).toBeInTheDocument(); expect(writes).toHaveLength(0); });
it('requires explicit immutable type and temperature choices with supported fields only', async () => {
  mount(); const ev = userEvent.setup(); await ev.click(await screen.findByRole('button', { name: 'Create location' }));
  expect(screen.queryByLabelText(/Description/)).not.toBeInTheDocument(); expect(screen.queryByLabelText(/Parent/)).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Location name'), { target: { value: 'Synthetic new storage' } }); fireEvent.change(screen.getByLabelText('Permanent code'), { target: { value: 'SYNTHETIC_NEW' } });
  await ev.click(screen.getByRole('button', { name: 'Refresh and review change' })); await screen.findByText('Choose an explicit location type and temperature zone.'); expect(writes).toHaveLength(0);
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Permanent location type' }), { key: 'ArrowDown' }); await ev.click(screen.getByRole('option', { name: 'Store' }));
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Permanent temperature zone' }), { key: 'ArrowDown' }); await ev.click(screen.getByRole('option', { name: 'Ambient' }));
  await review(ev); await ev.click(screen.getByRole('button', { name: 'Confirm reviewed change' })); await screen.findByText('Original change confirmed');
  expect(writes[0].input).toEqual({ action: 'create', client_request_id: expect.any(String), code: 'SYNTHETIC_NEW', name: 'Synthetic new storage', location_type: 'store', temperature_zone: 'ambient' });
});
it('rejects a pending exact detail after authority A→B→A without reviving unsent consent', async () => {
  const view = mount(); const ev = userEvent.setup(); await openRename(ev); detailMode = 'pending'; await ev.click(screen.getByRole('button', { name: 'Refresh and review change' })); await waitFor(() => expect(finish).toBeTypeOf('function'));
  const original = structuredClone(user); user.accessContext.permission_version = 2; bind(); view.update(); user = original; bind(); view.update();
  await act(async () => finish()); expect(screen.queryByLabelText('I reviewed this exact storage-location change')).not.toBeInTheDocument(); expect(screen.queryByDisplayValue('Synthetic reviewed new name')).not.toBeInTheDocument(); expect(writes).toHaveLength(0);
});
it.each([false, true])('a pending preparation digest observes later directory refresh=%s', async refreshed => {
  mount(); const ev = userEvent.setup(); await openRename(ev); const original = crypto.subtle.digest.bind(crypto.subtle); let release, enter, intercept = true;
  const paused = new Promise(resolve => { release = resolve; }), began = new Promise(resolve => { enter = resolve; });
  const spy = vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (algorithm, bytes) => { const text = new TextDecoder().decode(bytes); if (intercept && text.startsWith('{"action":"rename"')) { intercept = false; enter(); await paused; } return original(algorithm, bytes); });
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Refresh and review change' })); await began;
    if (refreshed) { current = { ...current, version: 2 }; await act(async () => { await client.invalidateQueries(); await new Promise(resolve => setTimeout(resolve, 0)); }); }
    await act(async () => { release(); });
    if (refreshed) await waitFor(() => expect(screen.queryByLabelText('I reviewed this exact storage-location change')).not.toBeInTheDocument());
    else expect(await screen.findByLabelText('I reviewed this exact storage-location change')).toBeInTheDocument();
    expect(writes).toHaveLength(0);
  } finally { release(); spy.mockRestore(); }
});
it.each([false,true])('same-millisecond source refresh changed=%s cannot reuse pending review', async changed => {
  vi.spyOn(Date,'now').mockReturnValue(1900000000000); mount(); const ev=userEvent.setup(); await openRename(ev);
  const original=crypto.subtle.digest.bind(crypto.subtle);let release,enter,intercept=true;const paused=new Promise(resolve=>{release=resolve;}),began=new Promise(resolve=>{enter=resolve;});
  const spy=vi.spyOn(crypto.subtle,'digest').mockImplementation(async(algorithm,bytes)=>{if(intercept&&new TextDecoder().decode(bytes).startsWith('{"action":"rename"')){intercept=false;enter();await paused;}return original(algorithm,bytes);});
  try{fireEvent.click(screen.getByRole('button',{name:'Refresh and review change'}));await began;if(changed){current={...current,version:2};await act(async()=>{await client.invalidateQueries();await new Promise(resolve=>setTimeout(resolve,0));});}await act(async()=>{release();});if(changed)await waitFor(()=>expect(screen.queryByLabelText('I reviewed this exact storage-location change')).not.toBeInTheDocument());else expect(await screen.findByLabelText('I reviewed this exact storage-location change')).toBeInTheDocument();expect(writes).toHaveLength(0);}finally{release();spy.mockRestore();}
});

it.each([false,true])('pending write observes read-only transition=%s without losing its exact retained request', async changed => {
 const view=mount(),ev=userEvent.setup();await openRename(ev);await review(ev);mode='pending';await ev.click(screen.getByRole('button',{name:'Confirm reviewed change'}));await waitFor(()=>expect(finish).toBeTypeOf('function'));const original=structuredClone(writes[0].input);
 if(changed){readOnly=true;bind();view.update();await screen.findByText('Change needs reconciliation');expect(screen.getByRole('button',{name:'Retry unchanged reviewed change'})).toBeDisabled();}
 await act(async()=>finish());
 if(changed){expect(screen.queryByText('Original change confirmed')).not.toBeInTheDocument();readOnly=false;bind();view.update();mode='ready';await ev.click(screen.getByRole('button',{name:'Retry unchanged reviewed change'}));await screen.findByText('Original change confirmed');expect(writes[1].input).toEqual(original);}
 else expect(await screen.findByText('Original change confirmed')).toBeInTheDocument();
});

it('allows ordinary view-only browsing without exposing management or credential authority',async()=>{user.adminAccess.capabilities=['inventory.view','patient.demographics.view'];mount();await screen.findByText(location.name);expect(screen.queryByRole('button',{name:'Rename '+location.name})).not.toBeInTheDocument();expect(screen.getByRole('button',{name:'Create location'})).toBeDisabled();expect(screen.queryByRole('button',{name:'Find original storage location result'})).not.toBeInTheDocument();expect(writes).toHaveLength(0);});
it('searches a bounded page and hashes the free-text query key instead of retaining raw search in cache metadata',async()=>{mount();const ev=userEvent.setup();await screen.findByText(location.name);await ev.click(screen.getByRole('button',{name:'Next'}));await screen.findByText('Synthetic location beyond first hundred');fireEvent.change(screen.getByLabelText('Find a location by name or code'),{target:{value:'Synthetic private search'}});await ev.click(screen.getByRole('button',{name:'Search locations'}));await waitFor(()=>expect(queries.at(-1)).toEqual({limit:25,is_active:true,search:'Synthetic private search'}));expect(JSON.stringify(client.getQueryCache().getAll().map(q=>q.queryKey))).not.toContain('Synthetic private search');expect(screen.getByText('Page 1 · Up to 25 locations')).toBeInTheDocument();});
it('preserves readable historical unknown classifications without enabling unsupported create choices',async()=>{current={...current,location_type:'historical_storage_kind',temperature_zone:'legacy_temperature'};mount();await screen.findByText('historical_storage_kind');expect(screen.getByText('legacy_temperature')).toBeInTheDocument();const ev=userEvent.setup();await openRename(ev);await review(ev);expect(screen.getByText('Permanent classification: historical_storage_kind · legacy_temperature')).toBeInTheDocument();expect(writes).toHaveLength(0);});
it.each([true,false])('shows registered stock navigation for an inventory role only when active=%s',async active=>{user.role='pharmacist';current={...current,is_active:active};mount();await screen.findByText(location.name);expect(Boolean(screen.queryByRole('button',{name:'View stock at '+location.name}))).toBe(active);});

it('mounts the Rust route through its lazy governed page without mounting the legacy directory adapter',async()=>{mount(true);await screen.findByText(location.name);expect(queries).toHaveLength(1);expect(legacyDirectory).not.toHaveBeenCalled();expect(queries[0]).toEqual({limit:25,is_active:true});expect(screen.getByRole('button',{name:'Create location'})).toBeInTheDocument();expect(writes).toHaveLength(0);});

it('identifies the chosen location before reviewing a retirement and moves focus to its fresh review', async () => {
  mount();
  const ev = userEvent.setup();
  await ev.click(await screen.findByRole('button', { name: 'Retire ' + location.name }));
  expect(screen.getByRole('dialog')).toHaveTextContent(location.name + ' (' + location.code + ')');
  await ev.click(screen.getByRole('button', { name: 'Refresh and review change' }));
  expect(await screen.findByText(/Check the details/)).toHaveFocus();
  expect(screen.getByRole('button', { name: 'Confirm reviewed change' })).toBeDisabled();
  expect(writes).toHaveLength(0);
});
