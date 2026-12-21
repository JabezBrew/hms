import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bindNetworkAccessGuard, resetNetworkAccessGuardForTests } from '@/lib/api/v2/networkAccessGuard';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { bindServerClock } from '@/shared/lib/serverClock';
import PatientDemographicsPage from '../PatientDemographicsPage';

const api = vi.hoisted(() => ({ getClinics: vi.fn(), postOutpatientIntake: vi.fn() }));
vi.mock('@/lib/api/v2/client', async importOriginal => ({ ...await importOriginal(), v2Api: api }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user, facilityCode: 'test' }) }));
vi.mock('@/contexts/ReadOnlyModeContext', () => ({ useReadOnlyMode: () => network }));
vi.mock('@/features/patients/hooks/usePatientQueries', () => ({
  usePatientDemographics: () => ({ data: patient }), useUpdatePatient: () => ({}),
}));
vi.mock('@/features/billing/hooks', () => ({ usePatientInsurance: () => ({ data: [] }) }));
vi.mock('@/features/patients/components/PatientProfileContext', () => ({ PatientProfileContext: () => null }));
vi.mock('@/features/patients/components/PatientContactDetails', () => ({ default: () => null }));
vi.mock('@/shared/hooks/usePageMeta', () => ({ usePageMeta: () => null }));

const runtime = window.__HMS_RUNTIME_CONFIG__;
const basePatient = {
  id: 'patient', name: 'Sample record', medical_record_number: 'TEST', record_status: 'registered',
};
const user = {
  id: 'staff', role: 'receptionist',
  adminAccess: { capabilities: ['appointment.view', 'appointment.manage', 'patient.demographics.view'] },
  accessContext: { facility_id: 'site', active_profile: 'clinic', patient_visibility: ['demographics'], features: ['appointments', 'patients'] },
};
const clinic = { id: 'clinic', name: 'Example clinic', code: 'EX', is_active: true };
let network;
let patient;
const missingDomMethods = ['hasPointerCapture', 'setPointerCapture', 'releasePointerCapture', 'scrollIntoView']
  .filter(name => !(name in Element.prototype));

beforeEach(() => {
  for (const method of missingDomMethods) {
    Object.defineProperty(Element.prototype, method, { configurable: true, value: () => false });
  }
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  patient = { ...basePatient };
  network = { networkConfirmed: true, canRead: true, canWrite: () => true, networkDecision: { classification: 'onsite' } };
  bindServerClock(network.networkDecision, { tokenRemaining: () => 60_000 });
  bindNetworkAccessGuard({ transportScope: 'test', authorityScope: authorizationIdentity(user), principal: { id: user.id } });
  api.getClinics.mockResolvedValue({ data: [clinic], page: { has_next: false } });
});
afterEach(() => {
  cleanup();
  for (const method of missingDomMethods) delete Element.prototype[method];
  resetNetworkAccessGuardForTests();
  window.__HMS_RUNTIME_CONFIG__ = runtime;
  vi.resetAllMocks();
});

function openProfile() {
  render(<QueryClientProvider client={new QueryClient()}>
    <MemoryRouter initialEntries={['/patients/patient/profile']}>
      <Routes>
        <Route path="/patients/:id/profile" element={<PatientDemographicsPage />} />
        <Route path="/clinics/clinic/waiting-room" element={<p>Clinic waiting room</p>} />
      </Routes>
    </MemoryRouter>
  </QueryClientProvider>);
}

async function selectClinic() {
  const keyboard = userEvent.setup();
  openProfile();
  expect(api.getClinics).not.toHaveBeenCalled();
  await keyboard.click(screen.getByRole('button', { name: 'Arrived Now' }));
  expect(screen.getByRole('dialog')).toHaveTextContent('Sample record · TEST');
  const checkIn = screen.getByRole('button', { name: 'Check In' });
  expect(checkIn).toBeDisabled();
  await keyboard.click(await screen.findByRole('combobox', { name: 'Clinic' }));
  await keyboard.click(screen.getByRole('option', { name: /Example clinic/ }));
  await keyboard.click(checkIn);
}

it('requires an active clinic and opens its waiting room after confirmed scoped outpatient intake', async () => {
  api.postOutpatientIntake.mockResolvedValueOnce({ data: {
    patient_id: patient.id, visit: { patient_id: patient.id, clinic_id: clinic.id, id: 'visit' },
  } });
  await selectClinic();
  expect(await screen.findByText('Clinic waiting room')).toBeVisible();
  expect(api.postOutpatientIntake).toHaveBeenCalledExactlyOnceWith({
    patient_id: patient.id, clinic_id: clinic.id, appointment_id: null, idempotency_key: expect.any(String),
  }, { signal: undefined });
});

it('keeps check-in disabled without active clinics and does not submit', async () => {
  api.getClinics.mockResolvedValueOnce({ data: [{ ...clinic, is_active: false }], page: { has_next: false } });
  openProfile();
  await userEvent.click(screen.getByRole('button', { name: 'Arrived Now' }));
  expect(await screen.findByText('No active clinics available.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Check In' })).toBeDisabled();
  expect(api.postOutpatientIntake).not.toHaveBeenCalled();
});

it('reaches an active clinic beyond an inactive page without selecting it automatically', async () => {
  api.getClinics.mockResolvedValueOnce({
    data: [{ ...clinic, is_active: false }], page: { has_next: true, next_cursor: 'next-page' },
  });
  openProfile();
  await userEvent.click(screen.getByRole('button', { name: 'Arrived Now' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Load more clinics' }));
  expect(await screen.findByRole('combobox', { name: 'Clinic' })).toHaveTextContent('Select a clinic');
  expect(api.getClinics).toHaveBeenLastCalledWith({ query: { limit: 50, cursor: 'next-page' }, signal: expect.any(AbortSignal) });
  expect(screen.getByRole('button', { name: 'Check In' })).toBeDisabled();
  expect(api.postOutpatientIntake).not.toHaveBeenCalled();
});

it('does not navigate or resubmit an intake with an unconfirmed result', async () => {
  api.postOutpatientIntake.mockResolvedValueOnce({ data: {
    patient_id: patient.id, visit: { patient_id: 'other', clinic_id: clinic.id, id: 'visit' },
  } });
  await selectClinic();
  expect(await screen.findByText(/Check-in could not be confirmed/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Check In' })).toBeDisabled();
  expect(api.postOutpatientIntake).toHaveBeenCalledTimes(1);
});

it('does not offer walk-in intake in read-only mode', () => {
  network.canWrite = () => false;
  openProfile();
  expect(screen.queryByRole('button', { name: 'Arrived Now' })).toBeNull();
  expect(api.getClinics).not.toHaveBeenCalled();
});

it.each([
  { record_status: 'restricted' },
  { record_status: 'entered_in_error' },
  { record_status: 'superseded' },
  { vital_status: 'deceased' },
])('does not offer ordinary walk-in intake for an ineligible record %o', (change) => {
  Object.assign(patient, change);
  openProfile();
  expect(screen.queryByRole('button', { name: 'Arrived Now' })).toBeNull();
  expect(api.getClinics).not.toHaveBeenCalled();
});
