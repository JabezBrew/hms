import { webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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
import BookableServiceDirectoryPage from '../BookableServiceDirectoryPage';
import BookableServiceRoute from '../BookableServiceRoute';
import { serviceApi, ServiceUnconfirmedError } from '../api';
import { inputDigest } from '../model';
import { actor, actorId, facilityId, service, otherId, envelope } from './fixtures';
const legacyDirectory = vi.hoisted(() => vi.fn(() => { throw new Error('Legacy directory hook mounted in Rust route'); }));
vi.mock('@/features/appointments/hooks', () => ({ useCreateSchedulingService: legacyDirectory }));
const runtime = window.__HMS_RUNTIME_CONFIG__;
let user, client, current, mode, writes, queries, readOnly, finish, detailMode, actualDetailCase, actualDecision;
const actualDetailGet = serviceApi.get;
function bind() { const transport = getV2ClientScopeKey(), authority = authorizationIdentity(user), principal = { id: actorId, facility_id: facilityId, active_profile: 'hospital' }; bindNetworkAccessGuard({ transportScope: transport, authorityScope: authority, principal }).update({ confirmed: true, decision: { access_allowed: true, read_only: readOnly, classification: 'onsite', policy_version: 1 } }); activateWriteUncertainty(principal, { authority, transport }); }
beforeEach(async ({ task }) => {
  actualDetailCase = task.name === 'hides former draft copies after fresh exact-detail403'; actualDecision = null;
  vi.stubGlobal('crypto', webcrypto); legacyDirectory.mockClear(); __resetV2ApiClientForTests(); window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' }; user = structuredClone(actor); readOnly = false; mode = 'ready'; detailMode = 'ready'; current = structuredClone(service); writes = []; queries = []; finish = null;
  configureV2ApiClient({ getAccessToken: () => 'SYNTHETIC-ORGANIZATION-WORKFLOW', getFacilityCode: () => 'QA', canRefreshSession: () => false }); bind(); client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: 2 } } });
  vi.spyOn(serviceApi, 'list').mockImplementation(async query => { queries.push(query); if (mode === 'denied') throw Object.assign(new Error('Current directory unavailable'), { status: 403 }); if (query.cursor) return envelope([{ ...current, id: otherId, code: 'SECOND-PAGE', name: 'Synthetic service beyond first hundred' }]); return envelope([current], 'synthetic-cursor-page-2'); });
  vi.spyOn(serviceApi, 'get').mockImplementation(async id => { if (detailMode === 'denied') throw Object.assign(new Error('Current unit unavailable'), { status: 403 }); if (detailMode === 'pending') return new Promise(resolve => { finish = () => resolve(structuredClone(current)); }); return structuredClone(id === service.id ? current : { ...service, id: otherId }); });
  vi.spyOn(serviceApi, 'write').mockImplementation(async command => { writes.push(structuredClone(command)); if (mode === 'lost') throw new ServiceUnconfirmedError(); if (mode === 'pending') return new Promise(resolve => { finish = () => resolve({ service: current, changed: true }); }); if (mode === 'conflict') throw Object.assign(new Error('Conflict'), { status: 409, data: { error: { code: 'appointment_type_version_conflict' } } }); const input = command.input; current = { ...current, ...(input.action === 'create' ? { code: input.code, version: 0 } : {}), name: input.action === 'metadata' || input.action === 'create' ? input.name : current.name, default_duration_minutes: input.default_duration_minutes ?? current.default_duration_minutes, is_active: input.action === 'retire' ? false : input.action === 'reactivate' ? true : current.is_active, version: input.action === 'create' ? 1 : current.version + 1 }; return { client_request_id: input.client_request_id, input_digest: await inputDigest(input), reviewed_input: input, recorded_by_user_id: actorId, service: current, changed: true, recorded_at: service.updated_at }; });
  vi.spyOn(serviceApi, 'recover').mockRejectedValue(Object.assign(new Error('Original result absent'), { status: 404 }));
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
    serviceApi.get.mockImplementation(async (...args) => {
      expect(networkClockCurrent(actualDecision)).toBe(true);
      try { return await actualDetailGet(...args); } catch (error) {
        expect(detailRequests).toBe(1); expect(isCurrentReadDenial(error)).toBe(true); expect(networkClockCurrent(actualDecision)).toBe(false); throw error;
      }
    });
  }
});
afterEach(async () => { cleanup(); await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); client.clear(); vi.restoreAllMocks(); __resetV2ApiClientForTests(); vi.unstubAllGlobals(); window.__HMS_RUNTIME_CONFIG__ = runtime; });
function mount(route = false) { const Provider = actualDetailCase ? ActualReadOnlyModeProvider : ReadOnlyModeProvider; const Page = route ? BookableServiceRoute : BookableServiceDirectoryPage; const tree = () => <QueryClientProvider client={client}><AuthContext.Provider value={{ user }}><Provider network={{ confirmed: true, decision: actualDetailCase ? actualDecision : { access_allowed: true, read_only: readOnly, classification: 'onsite', policy_version: 1 } }}><MemoryRouter><Page /></MemoryRouter></Provider></AuthContext.Provider></QueryClientProvider>; const view = render(tree()); return { update() { view.rerender(tree()); } }; }
async function openMetadata(ev) { await ev.click(await screen.findByRole('button', { name: 'Edit details for ' + service.name })); fireEvent.change(screen.getByLabelText('Service name'), { target: { value: 'Synthetic reviewed new name' } }); }
async function review(ev) { await ev.click(screen.getByRole('button', { name: 'Refresh and review change' })); await ev.click(await screen.findByLabelText('I reviewed this exact service change')); }
it('browses with real authority, no appointment role or privileged-factor invention and no mount write', async () => { mount(); await screen.findByText(service.name); expect(queries[0]).toEqual({ limit: 25 }); expect(writes).toHaveLength(0); expect(screen.getByRole('button', { name: 'Add service' })).toBeEnabled(); });
it.each(['capability', 'feature', 'demographics', 'visibility'])('guards current %s before mounting a directory query', missing => { if (missing === 'capability') user.adminAccess.capabilities = []; if (missing === 'feature') user.accessContext.features = []; if (missing === 'demographics') user.adminAccess.capabilities = ['appointment.view', 'appointment.manage']; if (missing === 'visibility') user.accessContext.patient_visibility = []; user.role = 'admin'; mount(); expect(screen.getByText('Bookable service administration unavailable')).toBeInTheDocument(); expect(queries).toHaveLength(0); expect(legacyDirectory).not.toHaveBeenCalled(); });
it('uses actual cursor pages and resets the cursor on an explicit retired filter', async () => { mount(); const ev = userEvent.setup(); await screen.findByText(service.name); await ev.click(screen.getByRole('button', { name: 'Next' })); await screen.findByText('Synthetic service beyond first hundred'); expect(queries.at(-1).cursor).toBe('synthetic-cursor-page-2'); fireEvent.keyDown(screen.getByRole('combobox', { name: 'Status' }), { key: 'ArrowDown' }); await ev.click(screen.getByRole('option', { name: 'Retired' })); await screen.findByText(service.name); expect(queries.at(-1)).toEqual({ limit: 25, is_active: false }); });
it('reaches the second service review by keyboard and disables row actions during read-only access', async () => {
  const second = { ...service, id: otherId, code: 'SECOND', name: 'Second synthetic service' };
  serviceApi.list.mockResolvedValueOnce(envelope([service, second]));
  const view = mount(), ev = userEvent.setup();
  const grid = await screen.findByRole('grid', { name: 'Bookable services' });
  const secondRow = within(grid).getByRole('row', { name: new RegExp(second.name) });
  const edit = within(secondRow).getByRole('button', { name: `Edit details for ${second.name}` });

  act(() => {
    readOnly = true;
    bind();
    view.update();
  });
  expect(edit).toBeDisabled();
  act(() => {
    readOnly = false;
    bind();
    view.update();
  });
  expect(edit).toBeEnabled();

  act(() => screen.getByRole('button', { name: 'Search services' }).focus());
  await ev.tab();
  await ev.keyboard('{ArrowDown}');
  expect(secondRow).toContainElement(document.activeElement);
  await ev.tab();
  expect(edit).toHaveFocus();
  await ev.keyboard('{Enter}');

  const dialog = await screen.findByRole('dialog', { name: 'Edit service details' });
  expect(within(dialog).getByLabelText('Service name')).toHaveValue(second.name);
  expect(writes).toHaveLength(0);
});
it('reviews the fresh exact version and both metadata fields before a separate confirmation', async () => { current.version = 4; mount(); const ev = userEvent.setup(); await openMetadata(ev); fireEvent.change(screen.getByLabelText('Default duration (minutes)'), { target: { value: '45' } }); expect(screen.getByText('Permanent code: SYNTHETIC')).toBeInTheDocument(); expect(screen.queryByLabelText('Permanent code')).not.toBeInTheDocument(); await review(ev); expect(writes).toHaveLength(0); await ev.click(screen.getByRole('button', { name: 'Confirm reviewed change' })); await screen.findByText('Original change confirmed'); expect(writes[0].input).toEqual({ action: 'metadata', client_request_id: expect.any(String), service_id: service.id, expected_version: 4, name: 'Synthetic reviewed new name', default_duration_minutes: 45 }); });
it('clears unsent review when fields change or a new source response is observed', async () => { mount(); const ev = userEvent.setup(); await openMetadata(ev); await review(ev); fireEvent.change(screen.getByLabelText('Default duration (minutes)'), { target: { value: '20' } }); expect(screen.queryByLabelText('I reviewed this exact service change')).not.toBeInTheDocument(); await review(ev); await act(async () => client.invalidateQueries()); await waitFor(() => expect(screen.queryByLabelText('I reviewed this exact service change')).not.toBeInTheDocument()); expect(writes).toHaveLength(0); });
it('retains one exact unknown UUID/body across ordinary close, paging, missing original and unchanged retry', async () => { mount(); const ev = userEvent.setup(); await openMetadata(ev); await review(ev); mode = 'lost'; await ev.click(screen.getByRole('button', { name: 'Confirm reviewed change' })); await screen.findByText('Change needs reconciliation'); const original = writes[0].input; await ev.click(screen.getByRole('button', { name: 'Close review', exact: true })); await ev.click(screen.getByRole('button', { name: 'Next' })); await screen.findByText('Synthetic service beyond first hundred'); await ev.click(screen.getByRole('button', { name: 'Review pending change' })); await ev.click(screen.getByRole('button', { name: 'Check original result' })); await screen.findByText(/A missing result does not authorize/); mode = 'ready'; await ev.click(screen.getByRole('button', { name: 'Retry unchanged reviewed change' })); await screen.findByText('Original change confirmed'); expect(writes).toHaveLength(2); expect(writes[1].input).toEqual(original); });
it('conceals protected draft and review on a current directory403 without reviving copies on retry', async () => { mount(); const ev = userEvent.setup(); await openMetadata(ev); await review(ev); mode = 'denied'; await act(async () => client.invalidateQueries()); await screen.findByText('Bookable service administration unavailable'); expect(screen.queryByDisplayValue('Synthetic reviewed new name')).not.toBeInTheDocument(); mode = 'ready'; await ev.click(screen.getByRole('button', { name: 'Retry' })); await screen.findByText(service.name); expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(writes).toHaveLength(0); });
it.each(['permission', 'feature'])('drops a pending save across %s A→B→A without publishing late proof', async change => { const view = mount(), ev = userEvent.setup(); await openMetadata(ev); await review(ev); mode = 'pending'; await ev.click(screen.getByRole('button', { name: 'Confirm reviewed change' })); await waitFor(() => expect(finish).toBeTypeOf('function')); const original = structuredClone(user); if (change === 'permission') user.accessContext.permission_version = 2; else user.accessContext.features = []; bind(); view.update(); user = original; bind(); view.update(); await act(async () => finish()); expect(screen.queryByText('Original change confirmed')).not.toBeInTheDocument(); expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(writes).toHaveLength(1); });
it('hides former draft copies after fresh exact-detail403', async () => { mount(); const ev = userEvent.setup(); await openMetadata(ev); detailMode = 'denied'; await ev.click(screen.getByRole('button', { name: 'Refresh and review change' })); await screen.findByText('Bookable service administration unavailable'); expect(screen.queryByDisplayValue('Synthetic reviewed new name')).not.toBeInTheDocument(); expect(writes).toHaveLength(0); });
it('requires fresh review after a definite version conflict', async () => { mount(); const ev = userEvent.setup(); await openMetadata(ev); await review(ev); mode = 'conflict'; await ev.click(screen.getByRole('button', { name: 'Confirm reviewed change' })); await screen.findByText(/This service changed after your review/); expect(screen.queryByLabelText('I reviewed this exact service change')).not.toBeInTheDocument(); });
it.each([true, false])('reviews the exact lifecycle operation without changing booked care, active=%s', async active => { current.is_active = active; mount(); const ev = userEvent.setup(); await ev.click(await screen.findByRole('button', { name: `${active ? 'Retire' : 'Reactivate'} ${service.name}` })); await review(ev); expect(within(screen.getByRole('dialog')).getByText(active ? /Existing appointments keep their booked times and are not cancelled/ : /Make this service available for new bookings again/)).toBeInTheDocument(); await ev.click(screen.getByRole('button', { name: 'Confirm reviewed change' })); await screen.findByText('Original change confirmed'); expect(writes[0].input).toEqual({ action: active ? 'retire' : 'reactivate', client_request_id: expect.any(String), service_id: service.id, expected_version: 1 }); });
it('offers only supported create fields and an explicit integer duration, with no automatic code substitution', async () => { mount(); const ev = userEvent.setup(); await ev.click(await screen.findByRole('button', { name: 'Add service' })); expect(screen.queryByLabelText(/Price|Color|Category/)).not.toBeInTheDocument(); fireEvent.change(screen.getByLabelText('Service name'), { target: { value: 'Synthetic new service' } }); fireEvent.change(screen.getByLabelText('Permanent code'), { target: { value: 'SYNTHETIC_NEW' } }); fireEvent.change(screen.getByLabelText('Default duration (minutes)'), { target: { value: '45' } }); await review(ev); await ev.click(screen.getByRole('button', { name: 'Confirm reviewed change' })); await screen.findByText('Original change confirmed'); expect(writes[0].input).toEqual({ action: 'create', client_request_id: expect.any(String), code: 'SYNTHETIC_NEW', name: 'Synthetic new service', default_duration_minutes: 45 }); });
it.each([false, true])('same-clock refreshed=%s cannot retain a pending digest review', async changed => { vi.spyOn(Date, 'now').mockReturnValue(1900000000000); mount(); const ev = userEvent.setup(); await openMetadata(ev); const original = crypto.subtle.digest.bind(crypto.subtle); let release, enter, intercept = true; const paused = new Promise(resolve => { release = resolve; }), began = new Promise(resolve => { enter = resolve; }); const spy = vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (algorithm, bytes) => { if (intercept && new TextDecoder().decode(bytes).startsWith('{"action":"metadata"')) { intercept = false; enter(); await paused; } return original(algorithm, bytes); }); try { fireEvent.click(screen.getByRole('button', { name: 'Refresh and review change' })); await began; if (changed) { current = { ...current, version: 2 }; await act(async () => { await client.invalidateQueries(); await new Promise(resolve => setTimeout(resolve, 0)); }); } await act(async () => release()); if (changed) await waitFor(() => expect(screen.queryByLabelText('I reviewed this exact service change')).not.toBeInTheDocument()); else expect(await screen.findByLabelText('I reviewed this exact service change')).toBeInTheDocument(); expect(writes).toHaveLength(0); } finally { release(); spy.mockRestore(); } });
it.each([false, true])('pending write observes read-only transition=%s while preserving its exact unknown request', async changed => { const view = mount(), ev = userEvent.setup(); await openMetadata(ev); await review(ev); mode = 'pending'; await ev.click(screen.getByRole('button', { name: 'Confirm reviewed change' })); await waitFor(() => expect(finish).toBeTypeOf('function')); const original = structuredClone(writes[0].input); if (changed) { readOnly = true; bind(); view.update(); await screen.findByText('Change needs reconciliation'); expect(screen.getByRole('button', { name: 'Retry unchanged reviewed change' })).toBeDisabled(); } await act(async () => finish()); if (changed) { expect(screen.queryByText('Original change confirmed')).not.toBeInTheDocument(); readOnly = false; bind(); view.update(); mode = 'ready'; await ev.click(screen.getByRole('button', { name: 'Retry unchanged reviewed change' })); await screen.findByText('Original change confirmed'); expect(writes[1].input).toEqual(original); } else expect(await screen.findByText('Original change confirmed')).toBeInTheDocument(); });
it('ordinary view authority exposes neither Add nor mutation actions or receipt recovery', async () => { user.adminAccess.capabilities = ['appointment.view', 'patient.demographics.view']; mount(); await screen.findByText(service.name); expect(screen.queryByRole('button', { name: 'Add service' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: 'Edit details for ' + service.name })).not.toBeInTheDocument(); expect(screen.getByText('Directory is read-only')).toBeInTheDocument(); expect(writes).toHaveLength(0); });
it('hashes applied search in cache keys and resets paging', async () => { mount(); const ev = userEvent.setup(); await screen.findByText(service.name); await ev.click(screen.getByRole('button', { name: 'Next' })); await screen.findByText('Synthetic service beyond first hundred'); fireEvent.change(screen.getByLabelText('Find a service by name or code'), { target: { value: 'Synthetic private search' } }); await ev.click(screen.getByRole('button', { name: 'Search services' })); await waitFor(() => expect(queries.at(-1)).toEqual({ limit: 25, search: 'Synthetic private search' })); expect(JSON.stringify(client.getQueryCache().getAll().map(query => query.queryKey))).not.toContain('Synthetic private search'); expect(screen.getByText('Page 1 · Up to 25 services')).toBeInTheDocument(); });
it('keeps historical duration visible and requires a supported replacement when editing', async () => { current.default_duration_minutes = 1441; mount(); const ev = userEvent.setup(); await screen.findByText('1441 minutes'); expect(screen.getByText(/Historical duration/)).toBeInTheDocument(); await openMetadata(ev); fireEvent.submit(document.getElementById('bookable-service-change')); await screen.findByText('Choose a whole default duration from 1 to 1440 minutes.'); expect(writes).toHaveLength(0); });
it('mounts the lazy Rust Host without invoking the legacy mutation hook', async () => { mount(true); await screen.findByText(service.name); expect(queries).toHaveLength(1); expect(legacyDirectory).not.toHaveBeenCalled(); expect(writes).toHaveLength(0); });
it('drops an unsent pending preparation when current write access becomes read-only', async () => { const view = mount(), ev = userEvent.setup(); await openMetadata(ev); detailMode = 'pending'; await ev.click(screen.getByRole('button', { name: 'Refresh and review change' })); await waitFor(() => expect(finish).toBeTypeOf('function')); readOnly = true; bind(); view.update(); await act(async () => finish()); expect(screen.queryByLabelText('I reviewed this exact service change')).not.toBeInTheDocument(); expect(screen.getByRole('button', { name: 'Refresh and review change' })).toBeDisabled(); expect(writes).toHaveLength(0); });

it.each([['', ''], [' ', '  ']])('shows missing legacy labels and preserves raw immutable code while correcting metadata code=%j name=%j', async (code, name) => {
  current = { ...current, code, name, default_duration_minutes: 2000 }; mount(); const ev = userEvent.setup(), label = `Unnamed legacy service (${service.id.slice(-8)})`;
  await screen.findByText(label); expect(screen.getByText(/Code not recorded/)).toBeInTheDocument();
  await ev.click(screen.getByRole('button', { name: 'Edit details for ' + label })); expect(screen.getByLabelText('Service name')).toHaveValue(name);
  expect(screen.getByText('Permanent code: Code not recorded')).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Service name'), { target: { value: 'Synthetic corrected legacy name' } }); fireEvent.change(screen.getByLabelText('Default duration (minutes)'), { target: { value: '45' } });
  await review(ev); expect(writes).toHaveLength(0); await ev.click(screen.getByRole('button', { name: 'Confirm reviewed change' })); await screen.findByText('Original change confirmed');
  expect(writes[0].previous).toMatchObject({ code, name, default_duration_minutes: 2000 }); expect(writes[0].input).toMatchObject({ action: 'metadata', name: 'Synthetic corrected legacy name', default_duration_minutes: 45 }); expect(current.code).toBe(code);
});
