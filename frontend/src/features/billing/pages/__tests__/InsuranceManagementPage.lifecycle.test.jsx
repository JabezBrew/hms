import { webcrypto } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReadOnlyModeProvider } from '@/contexts/ReadOnlyModeContext';
import { clockNetwork, clockToken } from '@/features/auth/__tests__/clock-fixtures';
import { networkApi } from '@/features/settings/network/api';
import { AuthContext } from '@/lib/auth/AuthContext';
import { __resetV2ApiClientForTests, configureV2ApiClient, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { bindNetworkAccessGuard } from '@/lib/api/v2/networkAccessGuard';
import { activateWriteUncertainty } from '@/lib/api/v2/writeUncertainty';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import InsuranceManagementPage from '../InsuranceManagementPage';

const actorId = 'b991d3c5-cd6d-4da6-aecc-baa2b45c6bf1';
const facilityId = '2d0df581-c45b-4c4b-aff6-9c209b644e49';
const providerId = 'c4539ee6-f5d6-4104-8812-0509311097c7';
const runtime = window.__HMS_RUNTIME_CONFIG__;
const json = (data) => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
const page = (data) => json({ data, page: { limit: 20, has_next: false, next_cursor: null } });
const provider = { id: providerId, code: 'LOCAL-PAYER', name: 'Local reported payer', payer_type: 'commercial', is_active: true, created_at: '2026-01-01T00:00:00Z' };
let client;
let writes;
let reported;

beforeEach(() => {
  __resetV2ApiClientForTests();
  vi.stubGlobal('crypto', webcrypto);
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' };
  const token = clockToken();
  configureV2ApiClient({ getAccessToken: () => token.access_token, getFacilityCode: () => 'HMS' });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  writes = [];
  reported = provider;
});

afterEach(() => {
  cleanup(); client.clear(); __resetV2ApiClientForTests(); vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
});

async function mount({ manage = true, readOnly = false } = {}) {
  const user = { id: actorId, facilityCode: 'HMS', adminAccess: { capabilities: manage ? ['billing.view', 'billing.manage'] : ['billing.view'] },
    accessContext: { facility_id: facilityId, active_profile: 'hospital' } };
  const transport = getV2ClientScopeKey();
  const authority = authorizationIdentity(user);
  const principal = { id: actorId, facility_id: facilityId, active_profile: 'hospital' };
  const binding = bindNetworkAccessGuard({ transportScope: transport, authorityScope: authority, principal });
  activateWriteUncertainty(principal, { transport, authority });
  vi.stubGlobal('fetch', vi.fn(async (url, request) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/auth/network-access')) return json({ data: { ...clockNetwork(), read_only: readOnly } });
    if (pathname.endsWith('/billing/insurance-providers')) return page([reported]);
    if (pathname.endsWith('/billing/patient-insurances')) return page([]);
    if (pathname.endsWith(`/insurance-administration/provider/${providerId}`)) return json({ data: {
      id: providerId, version: 5, is_active: true, fields: { kind: 'provider', code: provider.code, name: 'Exact provider name', payer_type: provider.payer_type },
    } });
    if (pathname.endsWith('/insurance-administration/changes') && request.method === 'POST') {
      const input = JSON.parse(request.body);
      writes.push(input);
      reported = { ...provider, ...input.fields, is_active: input.is_active };
      return json({ data: {
        client_request_id: input.client_request_id, recorded_by_user_id: actorId, reviewed_input: input,
        result: { id: providerId, version: input.id ? input.expected_version + 1 : 1, is_active: input.is_active, fields: input.fields },
      } });
    }
    throw new Error('Unexpected synthetic insurance test request');
  }));
  const decision = await networkApi.current();
  binding.update({ confirmed: true, decision });
  render(<AuthContext.Provider value={{ user, sessionReady: true }}><ReadOnlyModeProvider network={{ confirmed: true, decision }}>
    <QueryClientProvider client={client}><MemoryRouter><InsuranceManagementPage /></MemoryRouter></QueryClientProvider>
  </ReadOnlyModeProvider></AuthContext.Provider>);
  return userEvent.setup();
}

it('reviews a provider before recording an exact new catalog record', async () => {
  const person = await mount();
  const opener = await screen.findByRole('button', { name: 'Add provider' });
  opener.focus();
  await person.keyboard('{Enter}');
  const dialog = within(screen.getByRole('dialog', { name: 'Insurance record' }));
  await person.type(dialog.getByLabelText('Code'), 'COVER-01');
  await person.type(dialog.getByLabelText('Name'), 'Local cover record');
  await person.click(dialog.getByRole('button', { name: 'Review insurance change' }));
  expect(writes).toHaveLength(0);
  await person.click(dialog.getByRole('button', { name: 'Save insurance change' }));
  expect(await dialog.findByText('Insurance change saved.')).toBeInTheDocument();
  expect(writes).toEqual([{ client_request_id: expect.any(String), id: null, expected_version: null, is_active: true,
    fields: { kind: 'provider', code: 'COVER-01', name: 'Local cover record', payer_type: 'commercial' } }]);
});

it('uses the exact current provider and its version when making a record inactive', async () => {
  const person = await mount();
  await person.click(await screen.findByRole('button', { name: 'Review record' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Insurance record' }));
  expect(await dialog.findByDisplayValue('Exact provider name')).toBeInTheDocument();
  await person.click(dialog.getByRole('checkbox', { name: 'Active record' }));
  await person.click(dialog.getByRole('button', { name: 'Review insurance change' }));
  await person.click(dialog.getByRole('button', { name: 'Save insurance change' }));
  expect(await dialog.findByText('Insurance change saved.')).toBeInTheDocument();
  expect(writes[0]).toMatchObject({ id: providerId, expected_version: 5, is_active: false });
});

it.each([{ manage: false }, { readOnly: true }])('withholds writes while keeping reported policy and catalog reads available (%j)', async (access) => {
  await mount(access);
  expect(await screen.findByRole('grid', { name: 'Providers' })).toHaveTextContent('Local reported payer');
  expect(screen.getByText('Eligibility is unverified.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Add provider' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Record reported policy' })).not.toBeInTheDocument();
  expect(writes).toHaveLength(0);
});
