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

vi.mock('@/components/patients/PatientSelector', () => ({
  default: ({ onPatientSelect }) => <button type="button" onClick={() => onPatientSelect({
    id: 'baa2b45c-1111-4000-aa00-01abcc712ac4', name: 'Test patient', medical_record_number: 'TEST-ONLY',
  })}>Choose test patient</button>,
}));

const actorId = 'b991d3c5-cd6d-4da6-aecc-baa2b45c6bf1';
const facilityId = '2d0df581-c45b-4c4b-aff6-9c209b644e49';
const providerId = 'c4539ee6-f5d6-4104-8812-0509311097c7';
const runtime = window.__HMS_RUNTIME_CONFIG__;
const json = (data) => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
const page = (data) => json({ data, page: { limit: 20, has_next: false, next_cursor: null } });
const provider = { id: providerId, code: 'LOCAL-PAYER', name: 'Local reported payer', payer_type: 'commercial', is_active: true, created_at: '2026-01-01T00:00:00Z' };
const plan = { id: '63f91531-71ab-4a55-9200-5a20670f1b2c', provider_id: providerId, provider_name: provider.name,
  name: 'Test cover', code: 'COVER', coverage_percentage: 75, is_active: true };
const policy = { id: '64232751-68ab-4c21-a466-a104fdebd5a6', patient_name: 'Test profile', patient_code: 'TEST-CODE',
  patient_id: 'b04ddccb-addc-4ce2-8f48-f06c0059c191', plan_id: plan.id, plan_name: plan.name, provider_name: provider.name,
  policy_number: 'redacted', member_id: null, subscriber_number: null, valid_from: '2026-01-01', valid_until: null, is_active: true };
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

async function mount({ manage = true, readOnly = false, policyPlanId } = {}) {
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
    if (pathname.endsWith('/billing/insurance-plans')) return page([plan]);
    if (pathname.endsWith('/billing/patient-insurances')) return page(policyPlanId ? [policy] : []);
    if (pathname.endsWith(`/insurance-administration/patient_policy/${policy.id}`)) return json({ data: {
      id: policy.id, version: 2, is_active: true, fields: { kind: 'patient_policy', patient_id: policy.patient_id, plan_id: policyPlanId,
        member_id: 'SYNTH-MEMBER', subscriber_number: 'SYNTH-SUB', policy_number: 'SYNTH-POLICY', valid_from: policy.valid_from, valid_until: null },
    } });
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

it('identifies the chosen provider and code at plan review', async () => {
  const person = await mount();
  await person.click(await screen.findByRole('button', { name: 'Plans' }));
  expect(screen.getByRole('button', { name: 'Plans', pressed: true })).toBeInTheDocument();
  const plans = await screen.findByRole('grid', { name: 'Plans' });
  expect(plans).toHaveTextContent(provider.name);
  expect(plans).toHaveTextContent('75%');
  await person.click(screen.getByRole('button', { name: 'Add plan' }));
  const dialog = within(screen.getByRole('dialog'));
  await person.type(dialog.getByLabelText('Code'), 'NEW-CODE');
  await person.type(dialog.getByLabelText('Name'), 'New cover');
  await person.selectOptions(dialog.getByLabelText('Provider'), await dialog.findByRole('option', { name: provider.name }));
  await person.type(dialog.getByLabelText('Catalog coverage percentage'), '65');
  await person.click(dialog.getByRole('button', { name: 'Review insurance change' }));
  expect(dialog.getByText('Code: NEW-CODE')).toBeInTheDocument();
  expect(dialog.getByText('Provider: Local reported payer')).toBeInTheDocument();
  expect(writes).toHaveLength(0);
});

it('shows patient, plan and identifiers on policy review and retains choices when editing', async () => {
  const person = await mount();
  await person.click(await screen.findByRole('button', { name: 'Record reported policy' }));
  const dialog = within(screen.getByRole('dialog'));
  await person.click(dialog.getByRole('button', { name: 'Choose test patient' }));
  await person.selectOptions(dialog.getByLabelText('Provider'), await dialog.findByRole('option', { name: provider.name }));
  await person.selectOptions(dialog.getByLabelText('Plan'), await dialog.findByRole('option', { name: plan.name }));
  await person.type(dialog.getByLabelText('Policy number'), 'POLICY');
  await person.type(dialog.getByLabelText('Member ID'), 'MEMBER');
  await person.type(dialog.getByLabelText('Subscriber number'), 'SUBSCRIBER');
  const review = dialog.getByRole('button', { name: 'Review insurance change' });
  expect(review).toBeDisabled();
  expect(dialog.getByText('Valid from').parentElement).toHaveTextContent('Required');
  await person.type(dialog.getByLabelText('Valid from'), '2026-12-01');
  await person.click(review);
  for (const label of ['Patient: Test patient · TEST-ONLY', 'Provider: Local reported payer', 'Plan: Test cover',
    'Policy number: POLICY', 'Member ID: MEMBER', 'Subscriber number: SUBSCRIBER']) {
    expect(dialog.getByText(label)).toBeInTheDocument();
  }
  await person.click(dialog.getByRole('button', { name: 'Edit fields' }));
  expect(dialog.getByLabelText('Provider')).toHaveValue(provider.id);
  expect(dialog.getByLabelText('Plan')).toHaveValue(plan.id);
  expect(writes).toHaveLength(0);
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

it('shows protected member details only in the authorized review of the current policy', async () => {
  const person = await mount({ policyPlanId: plan.id });
  const open = await screen.findByRole('button', { name: 'Review reported policy' });
  expect(screen.queryByText('SYNTH-MEMBER')).not.toBeInTheDocument();
  await person.click(open);
  const dialog = within(screen.getByRole('dialog'));
  expect(await dialog.findByLabelText('Member ID')).toHaveValue('SYNTH-MEMBER');
  await person.click(dialog.getByRole('button', { name: 'Review insurance change' }));
  expect(dialog.getByText('Member ID: SYNTH-MEMBER')).toBeInTheDocument();
  expect(dialog.getByText('Plan: Test cover')).toBeInTheDocument();
  expect(dialog.getByText('Patient: Test profile · TEST-CODE')).toBeInTheDocument();
  expect(writes).toHaveLength(0);
});

it('does not present stale plan identity when the authorized policy detail changed', async () => {
  const person = await mount({ policyPlanId: 'cd1d4787-1d22-405c-86b7-a877ac33e793' });
  await person.click(await screen.findByRole('button', { name: 'Review reported policy' }));
  const dialog = within(screen.getByRole('dialog'));
  expect(await dialog.findByText(/This policy has changed/)).toBeInTheDocument();
  expect(dialog.queryByRole('button', { name: 'Review insurance change' })).not.toBeInTheDocument();
  expect(writes).toHaveLength(0);
});

it.each([{ manage: false }, { readOnly: true }])('withholds writes while keeping reported policy and catalog reads available (%j)', async (access) => {
  await mount(access);
  expect(await screen.findByRole('grid', { name: 'Providers' })).toHaveTextContent('Local reported payer');
  expect(screen.getByText('Eligibility is unverified.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Add provider' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Record reported policy' })).not.toBeInTheDocument();
  expect(writes).toHaveLength(0);
});
