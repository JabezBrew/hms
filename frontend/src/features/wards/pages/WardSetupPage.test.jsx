import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PageBreadcrumb } from '@/components/layout/PageBreadcrumb';
import { AuthContext } from '@/lib/auth/AuthContext';
import { configureV2ApiClient, __resetV2ApiClientForTests } from '@/lib/api/v2/client';
import { PageMetaProvider } from '@/shared/hooks/usePageMeta';
import WardSetupPage from './WardSetupPage';
import EditWardPage from './EditWardPage';
import { SectionManagement } from '../components/SectionManagement';

const seams = vi.hoisted(() => ({ writable: true }));
vi.mock('@/contexts/ReadOnlyModeContext', () => ({
  useReadOnlyMode: () => ({ networkConfirmed: true, canWrite: () => seams.writable, readonlyMessage: 'Read only' }),
}));

const actor = {
  id: 'actor', role: 'nurse', facilityCode: 'HMS',
  accessContext: { facility_id: 'facility', active_profile: 'outpatient', features: ['wards'] },
  adminAccess: { capabilities: ['ward.manage_beds', 'ward.view'] },
};
const ward = { id: '7f1f187c-10de-4aae-a442-142db1d508cd', code: 'WEST', name: 'West wing', status: 'active' };
const bed = { id: 'da456439-21fd-44ed-9b3f-a83f0dbd00d0', bed_code: 'W1', ward_id: ward.id, section_id: null, status: 'available' };
const json = data => new Response(JSON.stringify({ data }), { status: 200, headers: { 'content-type': 'application/json' } });
const original = window.__HMS_RUNTIME_CONFIG__;
let client;
beforeEach(() => {
  __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
  configureV2ApiClient({ getAccessToken: () => 'synthetic', getFacilityCode: () => 'HMS' });
  seams.writable = true;
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal('fetch', vi.fn(async url => json(url.endsWith('/beds') ? bed : ward)));
});
afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = original;
  __resetV2ApiClientForTests();
});

const page = (user = actor) => <AuthContext.Provider value={{ user, sessionReady: true }}>
  <QueryClientProvider client={client}>
    <MemoryRouter initialEntries={['/wards/new']}>
      <PageMetaProvider><PageBreadcrumb /><WardSetupPage /></PageMetaProvider>
    </MemoryRouter>
  </QueryClientProvider>
</AuthContext.Provider>;
const edit = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submitWard = () => {
  edit('Ward name', ' West wing ');
  edit('Ward code', ' WEST ');
  fireEvent.click(screen.getByRole('button', { name: 'Create ward' }));
};

it('removes the Wards breadcrumb when directory access is lost but bed management remains', () => {
  const view = render(page());
  expect(screen.getByRole('link', { name: 'Wards' })).toHaveAttribute('href', '/wards');
  view.rerender(page({ ...actor, adminAccess: { capabilities: ['ward.manage_beds'] } }));
  expect(screen.queryByRole('link', { name: 'Wards' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Create ward' })).toBeEnabled();
  expect(fetch).not.toHaveBeenCalled();
});

it('creates only the named ward, then one available bed tied to the confirmed ward', async () => {
  render(page());
  submitWard();
  await screen.findByLabelText('Bed code');
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ code: ward.code, name: ward.name });
  edit('Bed code', ' W1 ');
  const add = screen.getByRole('button', { name: 'Add bed' });
  fireEvent.click(add);
  fireEvent.click(add);
  await screen.findByText('Bed W1 added to West wing.');
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(fetch.mock.calls[1][0]).toMatch('/wards/' + ward.id + '/beds');
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ bed_code: 'W1', section_id: null });
  expect(screen.getByLabelText('Bed code')).toHaveValue('');
  expect(screen.getByRole('link', { name: 'Done' })).toHaveAttribute('href', '/wards/' + ward.id);
});

it('blocks role-only access, missing ward features and read-only changes', () => {
  const view = render(page({ ...actor, role: 'admin', adminAccess: { capabilities: [] } }));
  expect(screen.queryByLabelText('Ward code')).not.toBeInTheDocument();
  view.rerender(page({ ...actor, accessContext: { ...actor.accessContext, features: [] } }));
  expect(screen.queryByLabelText('Ward code')).not.toBeInTheDocument();
  seams.writable = false;
  view.rerender(page());
  submitWard();
  expect(screen.getByText('Read only')).toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
});

it('resets the open bed form on a change of operator', async () => {
  const view = render(page());
  submitWard();
  await screen.findByLabelText('Bed code');
  view.rerender(page({ ...actor, id: 'another-operator' }));
  expect(screen.queryByLabelText('Bed code')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Ward code')).toHaveValue('');
});

it('does not add a bed to an unconfirmed ward or replay creation', async () => {
  fetch.mockResolvedValueOnce(json({ ...ward, code: 'OTHER' }));
  render(page());
  submitWard();
  await screen.findByText(/change may already be saved/);
  expect(screen.queryByLabelText('Bed code')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Create ward' })).toBeDisabled();
  expect(fetch).toHaveBeenCalledTimes(1);
});

function renderWardAdmin(user, element = <EditWardPage />) {
  return render(
    <AuthContext.Provider value={{ user, sessionReady: true }}>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/wards/' + ward.id + '/edit']}>
          <PageMetaProvider>
            <Routes>
              <Route path="/wards/:wardId/edit" element={element} />
              <Route path="/wards/:wardId" element={<p>Ward overview</p>} />
            </Routes>
          </PageMetaProvider>
        </MemoryRouter>
      </QueryClientProvider>
    </AuthContext.Provider>,
  );
}

it.each(['admin', 'nurse', 'doctor'])('allows an administrator using the %s workspace to edit supported ward fields', async role => {
  renderWardAdmin({ ...actor, role, adminAccess: { capabilities: [...actor.adminAccess.capabilities, 'admin.staff.manage'] } });
  expect(await screen.findByLabelText('Ward Code')).toHaveValue('WEST');
  expect(screen.queryByLabelText(/Base Rate|Ward Type|Total Beds/i)).not.toBeInTheDocument();
  edit('Ward Code', 'WEST-2');
  fireEvent.click(screen.getByRole('button', { name: 'Update Ward' }));
  await screen.findByText('Ward overview');
  const patch = fetch.mock.calls.find(([, request]) => request.method === 'PATCH');
  expect(JSON.parse(patch[1].body)).toEqual({ name: ward.name, code: 'WEST-2', status: 'active' });
});

it.each([
  ['administration', ['ward.view', 'ward.manage_beds']],
  ['administration despite roster management', ['roster.manage', 'ward.view', 'ward.manage_beds']],
  ['viewing', ['admin.staff.manage', 'ward.manage_beds']],
  ['bed management', ['admin.staff.manage', 'ward.view']],
])('requires %s access before fetching an edit target, including for an admin label', (_, capabilities) => {
  renderWardAdmin({ ...actor, role: 'admin', adminAccess: { capabilities } });
  expect(screen.getByText('Ward editing unavailable')).toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
});

it('only offers persisted section fields and describes inactive status instead of permanent deletion', async () => {
  const section = { ...ward, ward_id: ward.id, name: 'East bay', code: 'E', id: bed.id };
  fetch.mockResolvedValueOnce(json([section]));
  renderWardAdmin({ ...actor, role: 'admin' }, <SectionManagement wardId={ward.id} />);
  await screen.findByText('East bay');
  expect(screen.getByRole('button', { name: 'Deactivate' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.queryByText(/tier|gender restriction|isolation/i)).not.toBeInTheDocument();
  expect(dialog.getByLabelText('Section Code')).toHaveValue('E');
  edit('Section Name', 'East wing');
  fireEvent.click(dialog.getByRole('button', { name: 'Update Section' }));
  await waitFor(() => {
    const patch = fetch.mock.calls.find(([, request]) => request.method === 'PATCH');
    expect(JSON.parse(patch[1].body)).toEqual({ code: 'E', name: 'East wing', status: 'active' });
  });
});
