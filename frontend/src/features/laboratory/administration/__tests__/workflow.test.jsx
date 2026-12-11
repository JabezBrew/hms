import { Suspense } from 'react';
// Component/HTTP-boundary coverage. No real authentication,
// native database, browser keyboard or rendered viewport acceptance is implied.
import { webcrypto } from 'node:crypto';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { BreadcrumbProvider } from '@/components/layout/PageBreadcrumb';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthContext } from '@/lib/auth/AuthContext';
import { ReadOnlyModeProvider } from '@/contexts/ReadOnlyModeContext';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey, v2Api } from '@/lib/api/v2/client';
import { bindNetworkAccessGuard } from '@/lib/api/v2/networkAccessGuard';
import { activateWriteUncertainty, getWriteUncertaintySnapshot } from '@/lib/api/v2/writeUncertainty';
import { authorizationIdentity, requestAuthorizationScope } from '@/shared/lib/authorizationScope';
import { networkApi } from '@/features/settings/network/api';
import { networkClockCurrent } from '@/lib/api/v2/networkAccessGuard';
import { useCatalogAccess } from '../useCatalogAccess';
import { NetworkAccessBoundary } from '@/features/settings/network/NetworkAccessBoundary';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { subscribeServerClockDenials } from '@/shared/lib/serverClock';
import { clockToken, clockNetwork, clockObservation, databaseNow } from '@/features/auth/__tests__/clock-fixtures';
import { featureRoutes } from '@/app/routes/featureRoutes';
import { renderRoutes } from '@/app/routes/renderRoutes';
import { ROUTE_LAYOUTS, SIDEBARS } from '@/app/routes/routeTypes';
import { SidebarProvider } from '@/components/ui/sidebar';
import { AppSidebar } from '@/components/layout/sidebar';
import LabCatalogAdministrationPage from '../LabCatalogAdministrationPage';
import { ids, testId, panelId, subject, input, result, listItem, page, manager } from './fixtures';
import { prepareCommand as prepareDefinitionCommand } from '../definitions/model';
import { original as definitionReceipt } from '../definitions/__tests__/fixtures';
import { configurationResult, configuredState } from '../configuration/__tests__/fixtures';
vi.mock('@/features/inbox/hooks', () => ({ useInboxCount: () => ({ count: 0 }) }));
// Production loads runtime-config before the entry module and navigation graph.
const boot = vi.hoisted(() => {
  const runtime = window.__HMS_RUNTIME_CONFIG__;
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  return { runtime };
});
const runtime = boot.runtime;
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const reply = value => json({ data: value, meta: {} });
let user, client, decision, current, writes, receipts, writeMode, detailMode, receiptMode, pending, holdNetwork, networkPending, currentPublisher, definitionWorkflow;
async function establish() {
  const principal = { id: user.id, facility_id: user.accessContext.facility_id, active_profile: user.accessContext.active_profile }, transport = getV2ClientScopeKey(), authority = authorizationIdentity(user);
  const binding = bindNetworkAccessGuard({ transportScope: transport, authorityScope: authority, principal, readOwnerValue: JSON.stringify(principal) }); activateWriteUncertainty(principal, { authority, transport });
  decision = await networkApi.current(); binding.update({ confirmed: true, decision });
}
beforeEach(async () => {
  vi.spyOn(window, 'matchMedia').mockImplementation(query => ({
    matches: false, media: query, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
  }));
  vi.stubGlobal('crypto', webcrypto); __resetV2ApiClientForTests(); window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  const token = clockToken({ ordinary: true }); configureV2ApiClient({ getAccessToken: () => token.access_token, getFacilityCode: () => 'QA27', canRefreshSession: () => false });
  user = manager(); current = { test: subject(), panel: subject('panel') }; writes = []; receipts = new Map(); writeMode = 'ok'; detailMode = 'ok'; receiptMode = 'ok'; pending = []; holdNetwork = false; networkPending = []; currentPublisher = null;
  definitionWorkflow = false;
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: 3 } } });
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    const address = new URL(url), path = address.pathname, kind = /panel-administration|\/panels\//.test(path) ? 'panel' : 'test';
    if (path.endsWith('/auth/network-access')) return holdNetwork ? new Promise(resolve => networkPending.push(() => resolve(reply(clockNetwork())))) : reply(clockNetwork());
    if (definitionWorkflow && path.endsWith('/auth/assurance')) return reply({
      password_verified_at: new Date(databaseNow).toISOString(), password_fresh_until: new Date(databaseNow + 900_000).toISOString(),
      assurance: { method: null, verified_at: null, expires_at: null, credential_id: null }, auth_clock: clockObservation(),
    });
    if (path.endsWith('/system/deployment-capabilities')) return json({ error: { code: 'forbidden' } }, 403);
    if (definitionWorkflow && path.endsWith('/definition') && path.includes('/laboratory/panels/')) return reply(configuredState('panel').definition);
    if (definitionWorkflow && path.endsWith('/turnaround')) return reply(configuredState('test_turnaround').definition);
    const valuesKind = /^\/api\/v2\/laboratory\/catalog-values\/(test|panel)\//.exec(path)?.[1];
    const definition = current[valuesKind]?.definition;
    if (options.method === 'GET' && definition && path === `/api/v2/laboratory/catalog-values/${valuesKind}/${definition.id}`) {
      return reply({ kind: valuesKind, subject_id: definition.id, version: String(definition.version),
        values: { list_price: valuesKind === 'test' ? { currency: 'GHS', amount_minor: 0 } : null, reference_ranges: [] } });
    }
    if (definitionWorkflow && path.includes('/catalog-configuration-commands/')) {
      const receipt = receipts.get(path.split('/').at(-1));
      return receipt ? reply(receipt) : json({ error: { code: 'not_found' } }, 404);
    }
    if (options.method === 'POST') {
      const wire = JSON.parse(options.body); writes.push({ path, wire });
      const configuration = path === '/api/v2/laboratory/panels' ? 'create_panel'
        : path.endsWith('/definition-corrections') && kind === 'panel' ? 'correct_panel_name'
          : path.endsWith('/turnaround-corrections') ? 'correct_test_turnaround' : null;
      if (definitionWorkflow && configuration) {
        const receipt = await configurationResult(configuration, wire, user.id);
        receipts.set(wire.client_request_id, receipt);
        if (writeMode === 'lost') throw new TypeError('Synthetic committed configuration reply loss');
        return reply(receipt);
      }
      if (definitionWorkflow && path === '/api/v2/laboratory/test-catalog') {
        const command = await prepareDefinitionCommand({ action: 'create', input: wire }, user.id);
        const receipt = definitionReceipt(command);
        return reply({ ...receipt, revision: { ...receipt.revision, recorded_by_user_id: user.id } });
      }
      const previous = current[kind], recorded = await result({ ...input(previous), ...wire }, previous); receipts.set(wire.client_request_id, recorded.receipt); current[kind] = recorded.receipt.subject;
      if (writeMode === 'lost') throw new TypeError('Synthetic committed reply loss');
      if (writeMode === 'pending') return new Promise(resolve => pending.push(() => resolve(reply(recorded.receipt))));
      if (writeMode === 'unconfirmed409') return json({ error: { code: 'laboratory_catalog_write_unconfirmed' } }, 409);
      return reply(recorded.receipt);
    }
    if (path.includes('/catalog-commands/')) {
      if (receiptMode === 'denied') return json({ error: { code: 'forbidden' } }, 403);
      const original = receipts.get(path.split('/').at(-1)); return original ? reply(original) : json({ error: { code: 'not_found' } }, 404);
    }
    if (/\/(?:test|panel)-administration$/.test(path)) {
      const row = listItem(current[kind]);
      if (address.searchParams.get('cursor')) row.id = ids[10];
      return json(page([row], address.searchParams.get('cursor') ? null : 'opaque-page-2'));
    }
    if (path.endsWith('/history')) return json(page([]));
    if (path.endsWith('/administration')) {
      if (detailMode === 'pending') return new Promise(resolve => pending.push(value => resolve(value || reply(current[kind]))));
      if (detailMode === 'denied') return json({ error: { code: 'forbidden' } }, 403);
      return reply(current[kind]);
    }
    return json({ error: { code: 'unexpected_synthetic_route' } }, 404);
  }));
  await establish(); fetch.mockClear();
});
afterEach(() => { cleanup(); client.clear(); __resetV2ApiClientForTests(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.__HMS_RUNTIME_CONFIG__ = runtime; });
function CatalogReadinessProbe() {
  const access = useCatalogAccess();
  currentPublisher = useScopedNotifications('clock-denial-probe');
  return <output aria-label="Current catalog readiness">{access.readReady ? 'ready' : 'blocked'}</output>;
}
function mount(path = '/laboratory/catalog-administration/tests', composite = false, probe = false, authoritative = false) {
  const route = featureRoutes.find(row => row.path === '/laboratory/catalog-administration/*');
  const auth = () => ({ user, isAuthenticated: true, ...(definitionWorkflow ? { sessionReady: true, getSessionBudget: () => ({ remaining: 600_000, localRemaining: 600_000, checking: false }) } : {}) });
  const authoritativeTree = () => <AuthContext.Provider value={{ user, isAuthenticated: true, sessionReady: true }}><QueryClientProvider client={client}><HelmetProvider><MemoryRouter initialEntries={[path]}><NetworkAccessBoundary><BreadcrumbProvider>{probe && <CatalogReadinessProbe />}<Suspense fallback={<p>Loading lab workspace</p>}><Routes><Route path="/laboratory/catalog-administration/*" element={<LabCatalogAdministrationPage />} /></Routes></Suspense></BreadcrumbProvider></NetworkAccessBoundary></MemoryRouter></HelmetProvider></QueryClientProvider></AuthContext.Provider>;
  const tree = () => <AuthContext.Provider value={auth()}><QueryClientProvider client={client}><ReadOnlyModeProvider network={{ confirmed: true, decision }}><HelmetProvider><MemoryRouter initialEntries={[path]}><BreadcrumbProvider>{probe && <CatalogReadinessProbe />}{composite && <SidebarProvider><AppSidebar sidebar={SIDEBARS.LABORATORY} /></SidebarProvider>}<Suspense fallback={<p>Loading lab workspace</p>}><Routes>{composite ? renderRoutes([{ ...route, layout: ROUTE_LAYOUTS.BARE }]) : <Route path="/laboratory/catalog-administration/*" element={<LabCatalogAdministrationPage />} />}<Route path="/feature-unavailable" element={<p>Unexpected global feature denial</p>} /><Route path="/unauthorized" element={<p>Current route authority unavailable</p>} /></Routes></Suspense></BreadcrumbProvider></MemoryRouter></HelmetProvider></ReadOnlyModeProvider></QueryClientProvider></AuthContext.Provider>;
  const content = () => authoritative ? authoritativeTree() : tree();
  const view = render(content()); return { ...view, update: () => view.rerender(content()) };
}
async function openReview() {
  const ev = userEvent.setup(); await ev.click(await screen.findByRole('button', { name: 'Review availability' })); fireEvent.change(screen.getByLabelText('Reason'), { target: { value: '  Synthetic reviewed reason  ' } });
  await ev.click(screen.getByRole('button', { name: 'Refresh and review availability' })); await ev.click(await screen.findByLabelText('I reviewed this exact availability change')); return ev;
}
it.each(['test', 'panel'])('renders sole-manager no-patient %s administration without a clinical catalog read or mount write', async kind => {
  const id = kind === 'test' ? testId : panelId;
  const resource = kind === 'test' ? 'test-catalog' : 'panels';
  const administrationPath = `/api/v2/laboratory/${resource}/${id}`;
  const valuesPath = `/api/v2/laboratory/catalog-values/${kind}/${id}`;
  mount(`/laboratory/catalog-administration/${kind === 'test' ? 'tests' : 'panels'}/${id}`);
  await screen.findByRole('heading', { name: 'Availability history' });
  const values = within(await screen.findByRole('region', { name: 'Catalogue values' }));
  expect(await values.findByText(kind === 'test' ? 'GHS 0.00' : 'Unconfigured')).toBeVisible();
  expect(writes).toHaveLength(0);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  const requests = fetch.mock.calls.map(([url, options]) => ({ address: new URL(url), method: options.method }));
  expect(new Set(requests.map(({ address }) => address.pathname)))
    .toEqual(new Set([`${administrationPath}/administration`, `${administrationPath}/history`, valuesPath]));
  expect(requests.map(({ method }) => method)).toEqual(requests.map(() => 'GET'));
  expect(requests.filter(({ address }) => address.pathname === valuesPath).map(({ address }) => address.search)).toEqual(['']);
});
it('denies an orderer/admin role without catalog authority before issuing requests', () => {
  user.role = 'admin'; user.adminAccess.capabilities = ['laboratory.order.manage', 'patient.demographics.view']; mount(); expect(screen.getByRole('heading', { name: 'Catalog administration unavailable' })).toBeInTheDocument(); expect(fetch).not.toHaveBeenCalled();
});
it('creates an explicitly inactive test through the catalog route with ordinary credential evidence', async () => {
  definitionWorkflow = true;
  mount('/laboratory/catalog-administration/tests', true);
  const ev = userEvent.setup();
  const open = await screen.findByRole('button', { name: 'Create custom test' });
  await waitFor(() => expect(open).toBeEnabled());
  await ev.click(open);
  await ev.type(screen.getByRole('textbox', { name: /Permanent test code/ }), 'synthetic_test');
  await ev.type(screen.getByRole('textbox', { name: /^Name/ }), 'Synthetic custom test');
  await ev.type(screen.getByRole('textbox', { name: /Specimen type/ }), 'serum');
  await ev.click(screen.getByRole('radio', { name: 'Inactive' }));
  await ev.type(screen.getByRole('textbox', { name: /Definition review reason/ }), 'Synthetic reviewed creation');
  await ev.click(screen.getByRole('button', { name: 'Refresh and review definition' }));
  const confirm = await screen.findByRole('button', { name: 'Confirm exact definition request' });
  expect(confirm).toBeDisabled();
  expect(writes).toHaveLength(0);
  await ev.click(screen.getByRole('checkbox', { name: 'I reviewed this exact test definition request' }));
  await ev.click(confirm);
  await screen.findByText('Definition request confirmed.');
  expect(writes).toEqual([{ path: '/api/v2/laboratory/test-catalog', wire: {
    client_request_id: expect.any(String), code: 'SYNTHETIC_TEST', name: 'Synthetic custom test', category: null,
    specimen_type: 'serum', result_unit: null, is_active: false, reason: 'Synthetic reviewed creation',
  } }]);
});
it.each([
  { page: 'panels', action: 'Create panel', path: '/api/v2/laboratory/panels', values: { code: 'SYNTHETIC_PANEL', name: 'New panel', is_active: false } },
  { page: `panels/${panelId}`, action: 'Rename panel', path: `/api/v2/laboratory/panels/${panelId}/definition-corrections`, values: { name: 'New panel', expected_version: '9007199254740993' }, lost: true },
  { page: `tests/${testId}`, action: 'Change turnaround estimate', path: `/api/v2/laboratory/test-catalog/${testId}/turnaround-corrections`, values: { turnaround_hours: 24, expected_version: '9007199254740993' } },
  { page: `tests/${testId}`, action: 'Change turnaround estimate', path: `/api/v2/laboratory/test-catalog/${testId}/turnaround-corrections`, values: { turnaround_hours: null, expected_version: '9007199254740993' } },
])('reviews $action through its actual generated catalog operation with $values', async ({ page, action, path, values, lost }) => {
  definitionWorkflow = true;
  if (lost) writeMode = 'lost';
  mount(`/laboratory/catalog-administration/${page}`, true);
  const ev = userEvent.setup();
  await ev.click(await screen.findByRole('button', { name: action, exact: true }));
  const reason = await screen.findByRole('textbox', { name: 'Reason', exact: true });
  await waitFor(() => expect(reason).toBeEnabled());
  if (values.code) {
    await ev.type(screen.getByRole('textbox', { name: 'Permanent panel code' }), 'synthetic_panel');
    await ev.click(screen.getByRole('radio', { name: 'Inactive' }));
  }
  if (values.name) await ev.type(screen.getByRole('textbox', { name: 'Panel name' }), values.name);
  if (Object.hasOwn(values, 'turnaround_hours')) {
    const known = values.turnaround_hours !== null;
    await ev.click(screen.getByRole('radio', { name: known ? 'Set hours' : 'Unknown' }));
    if (known) await ev.type(screen.getByRole('textbox', { name: 'Estimated hours' }), String(values.turnaround_hours));
  }
  await ev.type(reason, 'Synthetic configuration review');
  await ev.click(screen.getByRole('button', { name: 'Review configuration' }));
  const confirm = await screen.findByRole('button', { name: 'Confirm configuration' });
  expect(confirm).toBeDisabled();
  expect(writes).toHaveLength(0);
  await ev.click(screen.getByRole('checkbox', { name: 'I reviewed this exact catalog configuration' }));
  await ev.click(confirm);
  if (lost) {
    await ev.click(await screen.findByRole('button', { name: 'Check original configuration result' }));
    await ev.click(await screen.findByRole('button', { name: 'Accept original configuration result' }));
  }
  expect(await screen.findByRole('button', { name: 'Refresh catalog and finish' })).toBeEnabled();
  expect(writes).toEqual([{ path, wire: { client_request_id: expect.any(String), reason: 'Synthetic configuration review', ...values } }]);
  const originalGets = fetch.mock.calls.filter(([url]) => new URL(url).pathname.endsWith(`/catalog-configuration-commands/${writes[0].wire.client_request_id}`));
  expect(originalGets).toHaveLength(lost ? 1 : 0);
});
it('uses server cursors and resets them on explicit literal search rather than loading all rows', async () => {
  mount(); const ev = userEvent.setup(); await screen.findByRole('grid'); await ev.click(screen.getByRole('button', { name: 'Next page' })); await waitFor(() => expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled());
  expect(new URL(fetch.mock.calls.at(-1)[0]).searchParams.get('cursor')).toBe('opaque-page-2'); fireEvent.change(screen.getByLabelText('Code or name'), { target: { value: 'Synthetic_% literal' } }); await ev.click(screen.getByRole('button', { name: 'Search definitions' })); await waitFor(() => expect(new URL(fetch.mock.calls.at(-1)[0]).searchParams.get('search')).toBe('Synthetic_% literal')); expect(new URL(fetch.mock.calls.at(-1)[0]).searchParams.has('cursor')).toBe(false); expect(writes).toHaveLength(0);
});
it('preserves the applied search when opening the same directory or switching directory types', async () => {
  mount();
  const ev = userEvent.setup();
  await screen.findByRole('grid', { name: 'Laboratory test definitions' });
  await ev.type(screen.getByLabelText('Code or name'), 'Synthetic test');
  await ev.click(screen.getByRole('button', { name: 'Search definitions' }));
  await screen.findByRole('grid', { name: 'Laboratory test definitions' });
  await ev.click(screen.getByRole('button', { name: 'Tests', exact: true }));
  await screen.findByRole('grid', { name: 'Laboratory test definitions' });
  expect(screen.getByLabelText('Code or name')).toHaveValue('Synthetic test');
  expect(new URL(fetch.mock.calls.at(-1)[0]).searchParams.get('search')).toBe('Synthetic test');

  await ev.click(screen.getByRole('button', { name: 'Panels', exact: true }));
  await screen.findByRole('grid', { name: 'Laboratory panel definitions' });
  expect(screen.getByLabelText('Code or name')).toHaveValue('');
  await ev.click(screen.getByRole('button', { name: 'Tests', exact: true }));
  await screen.findByRole('grid', { name: 'Laboratory test definitions' });
  expect(screen.getByLabelText('Code or name')).toHaveValue('Synthetic test');
  expect(new URL(fetch.mock.calls.at(-1)[0]).searchParams.get('search')).toBe('Synthetic test');
});
it.each(['footer', 'Escape', 'close icon'])('returns focus to the exact connected opener after unsent %s cancellation', async method => {
  mount(`/laboratory/catalog-administration/tests/${testId}`); const ev = userEvent.setup(), opener = await screen.findByRole('button', { name: 'Review availability' }); await ev.click(opener);
  if (method === 'footer') await ev.click(screen.getByRole('button', { name: 'Close availability review' })); else if (method === 'Escape') await ev.keyboard('{Escape}'); else await ev.click(screen.getByRole('button', { name: 'Close', exact: true }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument()); await waitFor(() => expect(opener).toHaveFocus()); expect(writes).toHaveLength(0);
});
it('requires separate exact consent, clears it on input change, and latches one POST while dismissal is locked', async () => {
  mount(`/laboratory/catalog-administration/tests/${testId}`); const ev = await openReview(); fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Different reviewed reason' } }); expect(screen.queryByLabelText('I reviewed this exact availability change')).not.toBeInTheDocument();
  await ev.click(screen.getByRole('button', { name: 'Refresh and review availability' })); await ev.click(await screen.findByLabelText('I reviewed this exact availability change')); writeMode = 'pending';
  const submit = screen.getByRole('button', { name: 'Confirm reviewed availability' }); fireEvent.click(submit); fireEvent.click(submit); await waitFor(() => expect(writes).toHaveLength(1)); expect(screen.getByRole('button', { name: 'Close availability review' })).toBeDisabled();
  await act(async () => pending[0]()); await screen.findByText('Original availability result confirmed'); expect(writes[0].wire).toEqual({ client_request_id: expect.any(String), expected_version: 1, is_active: false, reason: 'Different reviewed reason' });
});
it.each(['lost', 'unconfirmed409'])('keeps %s unknown across navigation and recovers the original without a secondPOST after later state', async mode => {
  mount(`/laboratory/catalog-administration/tests/${testId}`); const ev = await openReview(); writeMode = mode; await ev.click(screen.getByRole('button', { name: 'Confirm reviewed availability' })); await screen.findByText('Availability change needs reconciliation'); expect(writes).toHaveLength(1);
  current.test = subject('test', { version: 5 }); await ev.click(screen.getByRole('button', { name: 'Close availability review' })); await ev.click(screen.getByRole('button', { name: 'Back to definitions' })); await screen.findByRole('grid'); await ev.click(screen.getByRole('button', { name: 'Review pending availability change' })); await ev.click(screen.getByRole('button', { name: 'Check original availability result' })); await screen.findByText('Original availability result confirmed'); expect(writes).toHaveLength(1); expect(getWriteUncertaintySnapshot().entries).toHaveLength(0);
});
it('cancels source preparation and discards its late response after close', async () => {
  mount(`/laboratory/catalog-administration/tests/${testId}`); const ev = userEvent.setup(); await ev.click(await screen.findByRole('button', { name: 'Review availability' })); fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Synthetic reason' } }); detailMode = 'pending'; await ev.click(screen.getByRole('button', { name: 'Refresh and review availability' })); await waitFor(() => expect(pending).toHaveLength(1)); const oldSignal = fetch.mock.calls.at(-1)[1].signal;
  await ev.click(screen.getByRole('button', { name: 'Close availability review' })); expect(oldSignal.aborted).toBe(true); await act(async () => pending[0]()); expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(writes).toHaveLength(0);
});
it('hides current detail and copied review after an actual targeted source denial', async () => {
  mount(`/laboratory/catalog-administration/tests/${testId}`); const ev = userEvent.setup(); await ev.click(await screen.findByRole('button', { name: 'Review availability' })); fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Synthetic copied reason' } }); detailMode = 'denied'; await ev.click(screen.getByRole('button', { name: 'Refresh and review availability' })); await screen.findByRole('heading', { name: 'Catalog administration unavailable' }); expect(screen.queryByDisplayValue('Synthetic copied reason')).not.toBeInTheDocument(); expect(writes).toHaveLength(0);
});
it('discards copied intent on committed actorA→B→A and never revives the old preparation callback', async () => {
  const view = mount(`/laboratory/catalog-administration/tests/${testId}`), ev = userEvent.setup(); await ev.click(await screen.findByRole('button', { name: 'Review availability' })); detailMode = 'pending'; await ev.click(screen.getByRole('button', { name: 'Refresh and review availability' })); await waitFor(() => expect(pending).toHaveLength(1)); const old = pending[0], original = structuredClone(user);
  detailMode = 'ok'; user = { ...user, id: ids[8] }; await act(async () => { await establish(); view.update(); }); await screen.findByRole('button', { name: 'Review availability' }); user = original; await act(async () => { await establish(); view.update(); }); await screen.findByRole('button', { name: 'Review availability' }); await act(async () => old()); expect(screen.queryByRole('dialog')).not.toBeInTheDocument(); expect(writes).toHaveLength(0);
});

it('reaches actual composite route/FeatureBasedRoute and sidebar with sole grant after a real denied global metadata read', async () => {
  await client.fetchQuery({ queryKey: ['system', 'deployment-capabilities', requestAuthorizationScope(user, getV2ClientScopeKey())], queryFn: () => v2Api.getSystemDeploymentCapabilities(), retry: false }).catch(() => {});
  await establish(); const deniedRequests = fetch.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/system/deployment-capabilities')).length; expect(deniedRequests).toBe(1);
  mount(`/laboratory/catalog-administration/tests/${testId}`, true); await screen.findByRole('heading', { name: 'Availability history' }); expect(screen.getByRole('link', { name: 'Catalog administration' })).toBeInTheDocument(); expect(screen.queryByText('Unexpected global feature denial')).not.toBeInTheDocument();
  const ev = await openReview(); await ev.click(screen.getByRole('button', { name: 'Confirm reviewed availability' })); await screen.findByText('Original availability result confirmed'); expect(writes).toHaveLength(1); expect(fetch.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/system/deployment-capabilities'))).toHaveLength(1);
});
it.each(['capability', 'feature'])('removes composite route/sidebar protected content when current %s is revoked', async field => {
  const view = mount(`/laboratory/catalog-administration/tests/${testId}`, true); await screen.findByRole('button', { name: 'Review availability' });
  if (field === 'capability') user = { ...user, adminAccess: { capabilities: [] }, accessContext: { ...user.accessContext, permission_version: 2 } };
  else user = { ...user, accessContext: { ...user.accessContext, features: [] } };
  view.update(); await screen.findByText(field === 'capability' ? 'Current route authority unavailable' : 'Catalog administration unavailable'); expect(screen.queryByRole('link', { name: 'Catalog administration' })).not.toBeInTheDocument(); expect(screen.queryByRole('button', { name: 'Review availability' })).not.toBeInTheDocument(); expect(writes).toHaveLength(0);
});

it('reactively masks retained catalog readiness and exact review after an unrelated real403 without changing provider input', async () => {
  const view = mount(`/laboratory/catalog-administration/tests/${testId}`, false, true);
  await screen.findByRole('heading', { name: 'Availability history' });
  const ev = await openReview();
  expect(screen.getByLabelText('Current catalog readiness')).toHaveTextContent('ready');
  expect(screen.getByRole('button', { name: 'Confirm reviewed availability' })).toBeEnabled();
  const originalDecision = decision, originalLease = currentPublisher();
  expect(originalLease.isCurrent()).toBe(true);
  await act(async () => { await expect(v2Api.getSystemDeploymentCapabilities()).rejects.toMatchObject({ status: 403 }); });
  expect(decision).toBe(originalDecision);
  expect(networkClockCurrent(originalDecision)).toBe(false);
  expect(originalLease.isCurrent()).toBe(false);
  await waitFor(() => expect(screen.getByLabelText('Current catalog readiness')).toHaveTextContent('blocked'));
  expect(screen.queryByRole('heading', { name: 'Availability history', hidden: true })).not.toBeInTheDocument();
  expect(screen.queryByText('Synthetic specimen')).not.toBeInTheDocument();
  expect(screen.queryByDisplayValue('  Synthetic reviewed reason  ')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('I reviewed this exact availability change')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Confirm reviewed availability' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Refresh and review availability' })).toBeDisabled();
  expect(writes).toHaveLength(0);
  view.update();
  expect(screen.getByLabelText('Current catalog readiness')).toHaveTextContent('blocked');
  expect(fetch.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/auth/network-access'))).toHaveLength(0);
  await act(async () => { await establish(); view.update(); });
  await ev.click(screen.getByRole('button', { name: 'Close availability review' }));
  await screen.findByRole('heading', { name: 'Availability history' });
  expect(networkClockCurrent(decision)).toBe(true);
  expect(decision).not.toBe(originalDecision);
  expect(originalLease.isCurrent()).toBe(false);
  expect(currentPublisher().isCurrent()).toBe(true);
  expect(screen.getByLabelText('Current catalog readiness')).toHaveTextContent('ready');
  expect(fetch.mock.calls.filter(([url]) => new URL(url).pathname.endsWith('/auth/network-access'))).toHaveLength(1);
  expect(screen.queryByLabelText('I reviewed this exact availability change')).not.toBeInTheDocument();
  await ev.click(screen.getByRole('button', { name: 'Review availability' }));
  expect(screen.getByLabelText('Reason')).toHaveValue('');
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Synthetic fresh review after denial' } });
  await ev.click(screen.getByRole('button', { name: 'Refresh and review availability' }));
  expect(await screen.findByLabelText('I reviewed this exact availability change')).not.toBeChecked();
  expect(screen.getByRole('button', { name: 'Confirm reviewed availability' })).toBeDisabled();
  expect(writes).toHaveLength(0);
});
it('conceals an original receipt after current proof is lost and restores it only through a fresh receipt read', async () => {
  const view = mount(`/laboratory/catalog-administration/tests/${testId}`, false, true);
  const ev = await openReview();
  await ev.click(screen.getByRole('button', { name: 'Confirm reviewed availability' }));
  await screen.findByText('Original availability result confirmed');
  expect(screen.getByText('"Synthetic reviewed reason"')).toBeInTheDocument();

  await act(async () => { await expect(v2Api.getSystemDeploymentCapabilities()).rejects.toMatchObject({ status: 403 }); });
  await waitFor(() => expect(screen.getByLabelText('Current catalog readiness')).toHaveTextContent('blocked'));
  expect(screen.queryByText('"Synthetic reviewed reason"')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Check original availability result' })).toBeDisabled();
  await act(async () => { await establish(); view.update(); });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Check original availability result' })).toBeEnabled());
  expect(screen.queryByText('"Synthetic reviewed reason"')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Retry exact reviewed change' })).not.toBeInTheDocument();

  await ev.click(screen.getByRole('button', { name: 'Check original availability result' }));
  await screen.findByText('"Synthetic reviewed reason"');
  expect(writes).toHaveLength(1);
  expect(fetch.mock.calls.filter(([url]) => new URL(url).pathname.endsWith(`/catalog-commands/${writes[0].wire.client_request_id}`))).toHaveLength(1);
});

it('keeps a preparation started before unrelated403 invalid after a genuine fresh network observation restores readiness', async () => {
  const view = mount(`/laboratory/catalog-administration/tests/${testId}`, false, true), ev = userEvent.setup();
  await ev.click(await screen.findByRole('button', { name: 'Review availability' }));
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Synthetic old preparation' } });
  detailMode = 'pending'; await ev.click(screen.getByRole('button', { name: 'Refresh and review availability' }));
  await waitFor(() => expect(pending).toHaveLength(1)); const old = pending[0];
  await act(async () => { await expect(v2Api.getSystemDeploymentCapabilities()).rejects.toMatchObject({ status: 403 }); });
  await waitFor(() => expect(screen.getByLabelText('Current catalog readiness')).toHaveTextContent('blocked'));
  detailMode = 'ok'; await act(async () => { await establish(); view.update(); });
  await waitFor(() => expect(screen.getByLabelText('Current catalog readiness')).toHaveTextContent('ready'));
  await act(async () => old());
  expect(screen.queryByLabelText('I reviewed this exact availability change')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Confirm reviewed availability' })).not.toBeInTheDocument();
  expect(writes).toHaveLength(0);
});

it('preserves a current target403 terminal denial across the actual boundary held-network recheck', async () => {
  mount(`/laboratory/catalog-administration/tests/${testId}`, false, true, true);
  const ev = userEvent.setup(); await ev.click(await screen.findByRole('button', { name: 'Review availability' }));
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Synthetic target denial reason' } });
  holdNetwork = true; detailMode = 'denied';
  await ev.click(screen.getByRole('button', { name: 'Refresh and review availability' }));
  await waitFor(() => expect(networkPending.length).toBeGreaterThan(0));
  expect(screen.queryByRole('button', { name: 'Review availability' })).not.toBeInTheDocument();
  expect(writes).toHaveLength(0);
  // Release only the real request already dispatched; any unintended denial
  // loop stays held instead of manufacturing repeated confirmation traffic.
  await act(async () => { networkPending.splice(0).forEach(release => release()); });
  await screen.findByRole('heading', { name: 'Catalog administration unavailable' });
  expect(screen.queryByRole('button', { name: 'Review availability' })).not.toBeInTheDocument();
  expect(screen.queryByDisplayValue('Synthetic target denial reason')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('I reviewed this exact availability change')).not.toBeInTheDocument();
  expect(writes).toHaveLength(0);
});

it('isolates a failing denial subscriber without interrupting real403 handling or later readiness subscribers', async () => {
  const unsubscribe = subscribeServerClockDenials(() => { throw new Error('Synthetic notification subscriber failure'); });
  try {
    mount(`/laboratory/catalog-administration/tests/${testId}`, false, true);
    await screen.findByRole('heading', { name: 'Availability history' });
    expect(screen.getByLabelText('Current catalog readiness')).toHaveTextContent('ready');
    await act(async () => { await expect(v2Api.getSystemDeploymentCapabilities()).rejects.toMatchObject({ status: 403 }); });
    await waitFor(() => expect(screen.getByLabelText('Current catalog readiness')).toHaveTextContent('blocked'));
    expect(writes).toHaveLength(0);
  } finally { unsubscribe(); }
});
