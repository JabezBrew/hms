import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PageMetaProvider } from '@/shared/hooks/usePageMeta';
import PatientDemographicsPage from '../PatientDemographicsPage';

const reads = vi.hoisted(() => ({
  identity: vi.fn(), getCurrentContexts: vi.fn(), postAppointmentsSearch: vi.fn(), getPatientConsentGrants: vi.fn(),
  insurance: vi.fn(), invoices: vi.fn(), contacts: vi.fn(),
}));
let user;
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user }) }));
vi.mock('@/lib/api/v2/client', async original => ({ ...await original(), v2Api: reads }));
vi.mock('@/contexts/ReadOnlyModeContext', () => ({ useReadOnlyMode: () => ({ canRead: true, canWrite: () => true }) }));
vi.mock('@/features/patients/hooks/usePatientQueries', () => ({
  usePatientDemographics: reads.identity, useUpdatePatient: () => ({}),
}));
vi.mock('@/features/patients/api', () => ({ patientsApi: reads }));
vi.mock('@/features/billing/hooks', () => ({ usePatientInsurance: reads.insurance, usePatientInvoices: reads.invoices }));
vi.mock('@/features/patients/components/PatientContactDetails', () => ({ default: reads.contacts }));
vi.mock('@/features/clinics/components/WalkInCheckInDialog', () => ({ default: () => null }));

const runtime = window.__HMS_RUNTIME_CONFIG__;
const id = '11111111-1111-4111-8111-111111111111';
const patient = { id, name: 'Synthetic identity', medical_record_number: 'PRIVATE-MRN', record_status: 'registered',
  gender: 'female', allergies: 'HIDDEN', notes: 'HIDDEN', vitals: 'HIDDEN', medications: 'HIDDEN' };
const visits = {
  patient_id: id,
  inpatient: [{ admission_case_id: 'admission', admitted_at: '2025-10-21T12:00:00Z', ward_name: 'Synthetic ward', bed_label: 'Bay 4', status: 'admitted' }],
  outpatient: [{ visit_id: 'visit', clinic_name: 'Synthetic clinic', checked_in_at: '2025-10-22T12:00:00Z', status: 'waiting' }],
  emergency: [{ visit_id: 'transfer', acuity: 'HIDDEN', checked_in_at: '2025-10-23T12:00:00Z' }],
};

beforeEach(() => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  user = {
    id: 'actor', role: 'receptionist',
    adminAccess: { capabilities: ['appointment.view', 'appointment.manage', 'patient.demographics.view', 'consent.manage'] },
    accessContext: { facility_id: 'facility', active_profile: 'hospital', features: ['patients', 'appointments'], patient_visibility: ['demographics'] },
  };
  reads.identity.mockReturnValue({ data: patient });
  reads.contacts.mockReturnValue(<p>Emergency contact</p>);
  reads.getCurrentContexts.mockResolvedValue(visits);
  reads.postAppointmentsSearch.mockResolvedValue({ data: [
    { id: 'own', patient_id: id, starts_at: '2027-11-02T12:00:00Z', status: 'scheduled', comment: 'HIDDEN' },
    { id: 'other', patient_id: 'other', starts_at: '2031-12-01T12:00:00Z', status: 'scheduled' },
  ] });
  reads.getPatientConsentGrants.mockResolvedValue({ data: [{
    id: '11111111-1111-4111-8111-111111111112', scope: 'billing_disclosure', purpose: 'HIDDEN', status: 'active',
    created_at: '2025-10-21T12:00:00Z', expires_at: null, revoked_at: null,
  }], page: { has_next: false } });
  reads.insurance.mockReturnValue({ data: { results: [{ id: 'policy', patient_id: id, plan_name: 'NHIS', member_id: 'MEMBER-ID', notes: 'HIDDEN' }] } });
  reads.invoices.mockReturnValue({ data: { results: [] } });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); window.__HMS_RUNTIME_CONFIG__ = runtime; });

function Location() {
  const { pathname, search } = useLocation();
  return <output aria-label="Route">{pathname}{search}</output>;
}

function openProfile() {
  const client = new QueryClient();
  render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={[`/patients/${id}/profile?tab=billing`]}>
      <PageMetaProvider>
        <Routes>
          <Route path="/patients/:id/profile" element={<PatientDemographicsPage />} />
          <Route path="/unauthorized" element={<p>Access denied</p>} />
        </Routes>
        <Location />
      </PageMetaProvider>
    </MemoryRouter>
  </QueryClientProvider>);
  return client;
}

function permitBilling() {
  user.adminAccess.capabilities.push('billing.view', 'patient.update');
  user.accessContext.features.push('billing');
  user.accessContext.patient_visibility.push('billing');
}

it('limits reception to matched records and operational status, even on a billing link', async () => {
  const logs = ['error', 'warn', 'info', 'log'].map(key => vi.spyOn(console, key).mockImplementation(() => {}));
  const client = openProfile();
  expect(await screen.findByText('Synthetic ward · Bay 4')).toBeVisible();
  expect(await screen.findByText('Billing disclosure')).toBeVisible();
  expect(screen.getByText('active')).toBeVisible();
  expect(screen.getByText('waiting')).toBeVisible();
  expect(screen.getByText('Emergency contact')).toBeVisible();
  expect(screen.getByText(/2027/)).toBeVisible();
  expect(screen.queryByText(/2031|HIDDEN/)).toBeNull();
  expect(reads.postAppointmentsSearch).toHaveBeenCalledWith({ search: patient.medical_record_number, status: 'scheduled', limit: 5 }, { signal: expect.any(AbortSignal) });
  expect(reads.insurance).not.toHaveBeenCalled();
  expect(reads.invoices).not.toHaveBeenCalled();
  expect(document.querySelector('a[href*="chronicle"]')).toBeNull();
  const queries = client.getQueryCache().getAll();
  expect(JSON.stringify(queries.map(q => q.state.data))).not.toContain('HIDDEN');
  const metadata = [document.title, screen.getByLabelText('Route').textContent, queries.map(q => q.queryKey), logs.map(spy => spy.mock.calls)];
  expect(JSON.stringify(metadata)).not.toMatch(/PRIVATE-MRN|Synthetic identity|HIDDEN|MEMBER-ID|Synthetic ward/);
});

it('shows only insurance when reception also holds the scoped billing grant', async () => {
  permitBilling();
  openProfile();
  expect(await screen.findByText('Member MEMBER-ID')).toBeVisible();
  expect(reads.invoices).not.toHaveBeenCalled();
  expect(screen.queryByRole('tab')).toBeNull();
});

it('restricts billing to identity, dates and billing records even with unrelated grants', async () => {
  permitBilling();
  user.role = 'billing';
  openProfile();
  expect(await screen.findByText(/Admission ·/)).toBeVisible();
  expect(screen.getByText('Member MEMBER-ID')).toBeVisible();
  expect(screen.getByText('Recent invoice balances')).toBeVisible();
  expect(screen.queryByText(/HIDDEN|Synthetic ward|waiting|Synthetic clinic/)).toBeNull();
  await userEvent.click(screen.getByRole('tab', { name: 'Identity' }));
  expect(screen.getByText('Personal Information')).toBeVisible();
  expect(screen.queryByRole('button', { name: /Schedule|Edit|Arrived/ })).toBeNull();
  expect(reads.postAppointmentsSearch).not.toHaveBeenCalled();
  expect(reads.getPatientConsentGrants).not.toHaveBeenCalled();
  expect(reads.contacts).not.toHaveBeenCalled();
});

it.each(['store_keeper', 'admin', 'lab_technician', 'pharmacist', 'billing'])('blocks %s without profile authority before any read', role => {
  user.role = role;
  openProfile();
  expect(screen.getByText('Access denied')).toBeVisible();
  expect(reads.identity).not.toHaveBeenCalled();
  expect(reads.getCurrentContexts).not.toHaveBeenCalled();
});

it('rejects mismatched visits and skips optional reads when permissions are absent', async () => {
  user.adminAccess.capabilities = ['patient.demographics.view'];
  reads.getCurrentContexts.mockResolvedValueOnce({ ...visits, patient_id: 'other' });
  openProfile();
  expect(await screen.findByText('Current visits unavailable')).toBeVisible();
  expect(screen.queryByText(/Synthetic ward/)).toBeNull();
  expect(reads.postAppointmentsSearch).not.toHaveBeenCalled();
  expect(reads.getPatientConsentGrants).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: /Schedule/ })).toBeNull();
});
