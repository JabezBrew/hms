import { render, screen, waitFor, within } from '@testing-library/react';
import { PageMetaProvider } from '@/shared/hooks/usePageMeta';
import { PageBreadcrumb } from '@/components/layout/PageBreadcrumb';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import PatientDemographicsPage from '../PatientDemographicsPage';
import PatientEditPage from '../PatientEditPage';

const patient = { id: '2ae66423-af86-467b-aab9-b0d6b9270973', name: 'Sample Patient', first_name: 'Sample', last_name: 'Patient',
  date_of_birth: '2000-01-01', gender: 'male' };
const mock = vi.hoisted(() => ({ rust: true, update: vi.fn(), getPatient: vi.fn() }));
vi.mock('@/lib/api/v2/runtime', () => ({ isRustV2ApiMode: () => mock.rust }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: {
  id: 'editor', role: 'doctor',
  adminAccess: { capabilities: ['patient.update', 'patient.demographics.view'] },
  accessContext: { facility_id: 'site', features: ['patients'], patient_visibility: ['demographics'] },
} }) }));
vi.mock('@/contexts/ReadOnlyModeContext', () => ({ useReadOnlyMode: () => ({ canWrite: () => true }) }));
vi.mock('@/features/patients/hooks/usePatientQueries', () => ({
  usePatientDemographics: () => ({ data: patient }), useUpdatePatient: () => ({ mutateAsync: mock.update }),
}));
vi.mock('@/features/patients/api', () => ({ patientsApi: { getPatient: mock.getPatient } }));
vi.mock('@/features/billing/hooks', () => ({ usePatientInsurance: () => ({ data: [] }) }));
vi.mock('@/components/patients/PatientForm', () => ({ default: () => <p>Legacy edit form</p> }));
vi.mock('@/features/patients/components/PatientContactDetails', () => ({ default: () => <p>Rust contact editor</p> }));
vi.mock('@/features/clinics/components/WalkInCheckInDialog', () => ({ default: () => null }));

function openEditRoute() {
  return render(<MemoryRouter initialEntries={[`/patients/${patient.id}/edit`]}><PageMetaProvider><Routes>
    <Route path="/patients/:id/edit" element={<PatientEditPage />} />
    <Route path="/patients/:id/profile" element={<PatientDemographicsPage />} />
  </Routes><PageBreadcrumb /></PageMetaProvider></MemoryRouter>);
}

beforeEach(() => {
  mock.rust = true;
  mock.update.mockReset().mockResolvedValue(patient);
  mock.getPatient.mockReset().mockResolvedValue(patient);
});

it('opens the Rust profile from the alternate edit route and preserves the sex edit', async () => {
  const keyboard = userEvent.setup();
  openEditRoute();
  expect(await screen.findByText('Rust contact editor')).toBeVisible();
  expect(screen.getByText(patient.name)).toBeVisible();
  await waitFor(() => expect(document.title).toBe('Patient Profile | Ossal'));
  expect(screen.getByRole('navigation', { name: 'breadcrumb' })).toHaveTextContent('Patient Profile');
  expect(mock.getPatient).not.toHaveBeenCalled();
  await keyboard.click(screen.getByRole('button', { name: 'Edit personal information' }));
  await keyboard.click(screen.getByRole('button', { name: /Male Sex|Sex Male/ }));
  await keyboard.click(within(screen.getByRole('listbox', { name: 'Sex' })).getByRole('option', { name: 'Other' }));
  await keyboard.click(screen.getByRole('button', { name: 'Save personal information' }));
  expect(mock.update).toHaveBeenCalledExactlyOnceWith({ id: patient.id, data: {
    first_name: 'Sample', last_name: 'Patient', date_of_birth: '2000-01-01', sex: 'other',
  } });
});

it('keeps the legacy edit form on its existing route', async () => {
  mock.rust = false;
  openEditRoute();
  expect(await screen.findByText('Legacy edit form')).toBeVisible();
  expect(mock.getPatient).toHaveBeenCalledExactlyOnceWith(patient.id);
  expect(screen.queryByText('Rust contact editor')).not.toBeInTheDocument();
});

it('focuses the editor from quick actions and edits the stored birth month', async () => {
  const keyboard = userEvent.setup();
  openEditRoute();
  await keyboard.click(await screen.findByRole('button', { name: 'Edit Information' }));
  expect(screen.getByRole('textbox', { name: 'First Name' })).toHaveFocus();
  const birthday = screen.getByLabelText('Date of Birth');
  await keyboard.click(birthday);
  expect(await screen.findByText('January')).toBeVisible();
  expect(screen.getByText('2000')).toBeVisible();
  await keyboard.keyboard('{Escape}');
  await keyboard.click(birthday);
  expect(await screen.findByText('2000')).toBeVisible();
  await keyboard.click(within(screen.getByRole('grid')).getByText('14'));
  expect(screen.queryByRole('grid')).not.toBeInTheDocument();
  await keyboard.click(screen.getByRole('button', { name: 'Save personal information' }));
  expect(mock.update).toHaveBeenCalledExactlyOnceWith({
    id: patient.id,
    data: { first_name: 'Sample', last_name: 'Patient', date_of_birth: '2000-01-14' },
  });
});
