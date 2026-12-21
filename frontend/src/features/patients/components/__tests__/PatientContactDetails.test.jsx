import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bindNetworkAccessGuard, resetNetworkAccessGuardForTests } from '@/lib/api/v2/networkAccessGuard';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { bindServerClock } from '@/shared/lib/serverClock';
import { patientContactFieldNames } from '@/lib/api/v2/patientContactDetailsProjection';
import PatientContactDetails from '../PatientContactDetails';

const methods = vi.hoisted(() => ({ getPatientContactDetails: vi.fn(), patchPatientContactDetails: vi.fn() }));
vi.mock('@/lib/api/v2/client', () => ({
  v2ApiWithResponseValidation: () => methods,
  getV2ClientScopeKey: () => 'test-transport',
  subscribeV2ClientScope: () => () => {},
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user }) }));
vi.mock('@/lib/api/v2/runtime', () => ({ isRustV2ApiMode: () => true }));
vi.mock('@/contexts/ReadOnlyModeContext', () => ({ useReadOnlyMode: () => network }));

const firstPatient = '2ae66423-af86-467b-aab9-b0d6b9270973';
const secondPatient = 'd48f0a17-d296-4fe6-9eb4-cc8ef3004103';
const currentVersion = '0328e6b3-9ab5-4b09-88db-79fdaebdda99';
const nextVersion = '36be0906-ca6a-44ff-9f93-f28c20b81b80';
const email = 'synthetic@example.test';
const sampleAddress = 'Sample Avenue';
let user;
let network;

function record(patientId, values = {}) {
  return { data: { patient_id: patientId, version: currentVersion,
    ...Object.fromEntries(patientContactFieldNames.map(name => [name, null])), email, address_line1: sampleAddress, ...values } };
}

function profile(patientId = firstPatient) {
  bindNetworkAccessGuard({ transportScope: 'test-transport', authorityScope: authorizationIdentity(user),
    principal: { id: user.id }, readOwnerValue: 'test-network-owner' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = id => <QueryClientProvider client={client}><PatientContactDetails patientId={id} /></QueryClientProvider>;
  const view = render(tree(patientId));
  return { client, show: id => view.rerender(tree(id)) };
}

beforeEach(() => {
  user = { id: 'synthetic-clerk', adminAccess: { capabilities: ['patient.update', 'patient.demographics.view'] } };
  network = { networkConfirmed: true, canRead: true, canWrite: () => true, networkDecision: { classification: 'onsite' } };
  bindServerClock(network.networkDecision, { tokenRemaining: () => 60_000 });
  methods.getPatientContactDetails.mockReset().mockImplementation(async ({ id }) => record(id));
  methods.patchPatientContactDetails.mockReset().mockImplementation(async ({ id }, { expected_version: _version, ...fields }) => record(id, fields));
});

afterEach(() => {
  cleanup();
  resetNetworkAccessGuardForTests();
});

it('edits contact details by keyboard and preserves omitted values while clearing one field', async () => {
  methods.getPatientContactDetails.mockResolvedValueOnce(record(firstPatient));
  methods.getPatientContactDetails.mockResolvedValueOnce(record(firstPatient, { version: nextVersion, email: null, city: 'Sample City' }));
  const keyboard = userEvent.setup();
  const { client } = profile();
  const edit = await screen.findByRole('button', { name: 'Edit contact details' });
  await keyboard.tab();
  expect(edit).toHaveFocus();
  await keyboard.keyboard('{Enter}');
  const form = screen.getByRole('form', { name: 'Edit contact details' });
  const emailInput = within(form).getByRole('textbox', { name: 'Email' });
  expect(emailInput).toHaveFocus();
  expect(within(form).getByRole('button', { name: 'Save contact details' })).toBeDisabled();
  await keyboard.clear(emailInput);
  await keyboard.type(within(form).getByRole('textbox', { name: 'City' }), ' Sample City ');
  await keyboard.click(within(form).getByRole('button', { name: 'Save contact details' }));

  expect(methods.patchPatientContactDetails).toHaveBeenCalledExactlyOnceWith(
    { id: firstPatient }, { expected_version: currentVersion, email: null, city: 'Sample City' }, { signal: expect.any(AbortSignal) },
  );
  expect(await screen.findByText('Sample City')).toBeVisible();
  expect(screen.getByText(sampleAddress)).toBeVisible();
  expect(screen.queryByText(email)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Edit contact details' })).toHaveFocus();
  expect(JSON.stringify(client.getQueryCache().getAll().map(query => query.queryKey))).not.toContain(firstPatient);
});

it('allows a fresh authorized read with no edit capability', async () => {
  user.adminAccess.capabilities = ['patient.demographics.view'];
  profile();
  expect(await screen.findByText(email)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Edit contact details' })).not.toBeInTheDocument();
});

it.each([
  ['Phone number', 'phone_number'],
  ['Contact phone', 'emergency_contact_phone'],
])('requires digits for a changed %s and preserves omitted numbers', async (label, field) => {
  const keyboard = userEvent.setup();
  methods.getPatientContactDetails.mockResolvedValueOnce(record(firstPatient, {
    phone_number: 'Existing unformatted value', emergency_contact_phone: 'Legacy contact',
  }));
  profile();
  await keyboard.click(await screen.findByRole('button', { name: 'Edit contact details' }));
  const input = screen.getByRole('textbox', { name: label });
  const save = screen.getByRole('button', { name: 'Save contact details' });
  await keyboard.clear(input);
  await keyboard.type(input, 'abc');
  await keyboard.click(save);
  expect(input).toHaveFocus();
  expect(input).toHaveAccessibleDescription('Enter a phone number containing digits or clear the field.');
  expect(methods.patchPatientContactDetails).not.toHaveBeenCalled();
  await keyboard.clear(input);
  await keyboard.type(input, '+233 00 000 0000');
  await keyboard.click(save);
  expect(methods.patchPatientContactDetails).toHaveBeenCalledExactlyOnceWith(
    { id: firstPatient }, { expected_version: currentVersion, [field]: '+233 00 000 0000' }, { signal: expect.any(AbortSignal) },
  );
});

it('discards fields on read denial and requires a new edit after recovery', async () => {
  const keyboard = userEvent.setup();
  const { client } = profile();
  await keyboard.click(await screen.findByRole('button', { name: 'Edit contact details' }));
  await keyboard.type(screen.getByRole('textbox', { name: 'City' }), 'Unsaved');
  methods.getPatientContactDetails.mockRejectedValueOnce({ status: 403 });
  await act(() => client.refetchQueries());

  expect(await screen.findByText('Contact details are unavailable.')).toBeVisible();
  expect(screen.queryByRole('textbox', { name: 'City' })).not.toBeInTheDocument();
  expect(screen.queryByText(email)).not.toBeInTheDocument();
  await keyboard.click(screen.getByRole('button', { name: 'Reload contact details' }));
  expect(await screen.findByText(email)).toBeVisible();
  await keyboard.click(screen.getByRole('button', { name: 'Edit contact details' }));
  expect(screen.getByRole('textbox', { name: 'City' })).toHaveValue('');
});

it('aborts a pending save and ignores its resolution after a patient switch', async () => {
  let complete;
  methods.patchPatientContactDetails.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  methods.getPatientContactDetails.mockResolvedValueOnce(record(firstPatient));
  methods.getPatientContactDetails.mockResolvedValueOnce(record(secondPatient, { email: 'second@example.test' }));
  const keyboard = userEvent.setup();
  const { show } = profile();
  await keyboard.click(await screen.findByRole('button', { name: 'Edit contact details' }));
  await keyboard.type(screen.getByRole('textbox', { name: 'Contact name' }), 'Sample Contact');
  await keyboard.click(screen.getByRole('button', { name: 'Save contact details' }));
  const signal = methods.patchPatientContactDetails.mock.calls[0][2].signal;
  show(secondPatient);
  expect(signal.aborted).toBe(true);
  expect(await screen.findByText('second@example.test')).toBeVisible();
  await act(() => complete(record(firstPatient, { version: nextVersion })));
  expect(screen.queryByText('Contact details saved.')).not.toBeInTheDocument();
  expect(screen.queryByText(email)).not.toBeInTheDocument();
  expect(methods.getPatientContactDetails).toHaveBeenCalledTimes(2);
});

it('reloads a version conflict and requires review of the new projection', async () => {
  methods.patchPatientContactDetails.mockRejectedValueOnce({ status: 409, data: { error: { code: 'patient_contact_version_conflict' } } });
  methods.getPatientContactDetails.mockResolvedValueOnce(record(firstPatient, { version: null }));
  methods.getPatientContactDetails.mockResolvedValueOnce(record(firstPatient, { version: nextVersion, emergency_contact_relationship: 'Sibling' }));
  const keyboard = userEvent.setup();
  profile();
  await keyboard.click(await screen.findByRole('button', { name: 'Edit contact details' }));
  await keyboard.type(screen.getByRole('textbox', { name: 'Relationship' }), 'Parent');
  await keyboard.click(screen.getByRole('button', { name: 'Save contact details' }));
  expect(await screen.findByText('Sibling')).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent('Contact details changed');
  expect(methods.patchPatientContactDetails).toHaveBeenCalledExactlyOnceWith(
    { id: firstPatient }, { expected_version: null, emergency_contact_relationship: 'Parent' }, { signal: expect.any(AbortSignal) },
  );
});

it('rejects a contact response for a different patient', async () => {
  methods.getPatientContactDetails.mockResolvedValueOnce(record(secondPatient));
  profile();
  expect(await screen.findByText('Contact details are unavailable.')).toBeVisible();
  expect(screen.queryByText(email)).not.toBeInTheDocument();
});

it('focuses the invalid field while preserving the draft after server validation', async () => {
  methods.patchPatientContactDetails.mockRejectedValueOnce({ status: 400, data: { error: {
    code: 'invalid_request', details: { email: ['Backend validation message'] },
  } } });
  const keyboard = userEvent.setup();
  profile();
  await keyboard.click(await screen.findByRole('button', { name: 'Edit contact details' }));
  const emailInput = screen.getByRole('textbox', { name: 'Email' });
  await keyboard.clear(emailInput);
  await keyboard.type(emailInput, 'invalid');
  await keyboard.type(screen.getByRole('textbox', { name: 'City' }), 'Unsaved city');
  await keyboard.click(screen.getByRole('button', { name: 'Save contact details' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Check the highlighted contact details.');
  expect(emailInput).toHaveFocus();
  expect(emailInput).toHaveAccessibleDescription('Enter a valid email address or clear the field.');
  expect(screen.getByRole('textbox', { name: 'City' })).toHaveValue('Unsaved city');
});
