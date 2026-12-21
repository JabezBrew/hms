import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { PageMetaProvider } from '@/shared/hooks/usePageMeta';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ReceptionistDashboard from './ReceptionistDashboard';

const appointment = {
  id: 'visit-1', patient_id: 'patient-1', clinic_id: 'clinic-1', patient_name: 'Synthetic Patient',
  patient_mrn: 'SYNTH', start_time: '2026-12-17T08:00:00Z', status: 'scheduled',
};
const mutate = vi.fn();
const checkInPatient = { mutate };
const dashboard = vi.fn();
let user;
beforeEach(() => {
  user = {
    id: 'user', role: 'receptionist',
    adminAccess: { capabilities: ['appointment.view', 'appointment.manage', 'patient.demographics.view', 'patient.create'] },
    accessContext: { features: ['appointments', 'patients', 'encounters', 'billing'], patient_visibility: ['demographics'] },
  };
});
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ facilityCode: 'TEST', user }) }));
vi.mock('@/features/care-areas/components/OutpatientQueue', () => ({
  default: () => <div>Clinic waiting room</div>,
}));
vi.mock('@/components/layout/layout', () => ({ Layout: ({ children }) => children }));
vi.mock('@/features/dashboards/hooks', () => ({
  useDashboardModuleGates: () => ({
    hasFeatureMap: true, patientRegistrationEnabled: true, appointmentsEnabled: true,
    outpatientEncountersEnabled: true, emergencyEncountersEnabled: true, billingEnabled: true,
  }),
  useReceptionDashboardLiveUpdates: () => ({ isConnected: false }),
  useReceptionistDashboard: options => dashboard(options),
  useDashboardActions: () => ({ checkInPatient }),
}));

function renderDashboard(initial = '/') {
  const router = createMemoryRouter([{
    path: '/',
    element: <PageMetaProvider><ReceptionistDashboard /></PageMetaProvider>,
  }, {
    path: '/appointments/create',
    element: <div>Schedule</div>,
  }, {
    path: '/patients/find-or-register',
    element: <div>Registration</div>,
  }, {
    path: '/patients/:id/profile',
    element: <div>Patient Profile</div>,
  }], { initialEntries: [initial] });
  render(<RouterProvider router={router} />);
  return router;
}

afterEach(() => {
  delete checkInPatient.isPending;
  delete checkInPatient.variables;
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('shows progress only for the selected appointment and blocks duplicate check-ins', () => {
  checkInPatient.isPending = true;
  checkInPatient.variables = { appointmentId: appointment.id };
  dashboard.mockReturnValue({ data: { check_in_queue: [appointment, { ...appointment, id: 'visit-2' }] } });
  renderDashboard();
  expect(screen.getByRole('button', { name: 'Checking in…' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Check In' })).toBeDisabled();
});

it('checks in the selected patient with the listed appointment and clinic identifiers', () => {
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
  dashboard.mockReturnValue({ data: { check_in_queue: [appointment], todays_appointments: [appointment] } });
  renderDashboard();
  expect(dashboard).toHaveBeenCalledWith(expect.objectContaining({
    reads: { appointments: true, patients: true, billing: false },
  }));
  expect(screen.queryByText('Outstanding invoices')).not.toBeInTheDocument();
  expect(screen.getByText(/up to 50 appointments/i)).toBeVisible();
  const action = screen.getByRole('button', { name: 'Check In' });
  expect(action).toHaveAccessibleDescription('Synthetic Patient SYNTH');
  fireEvent.click(action);
  expect(mutate).toHaveBeenCalledWith({ appointmentId: 'visit-1', patientId: 'patient-1', clinicId: 'clinic-1' });
});

it('keeps reception on the profile and omits triage and invoice reads despite extra grants', () => {
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
  user.accessContext.facility_id = 'facility';
  user.accessContext.features.push('emergency');
  user.accessContext.patient_visibility.push('billing', 'full_clinical');
  user.adminAccess.capabilities.push('billing.view', 'nursing.task.manage', 'clinical_documentation.view');
  dashboard.mockReturnValue({ data: { recent_registrations: [
    { id: 'opaque', full_name: appointment.patient_name, mrn: appointment.patient_mrn, notes: 'Private details' },
  ] } });
  const router = renderDashboard();
  expect(dashboard).toHaveBeenCalledWith(expect.objectContaining({
    reads: { appointments: true, patients: true, billing: false },
  }));
  expect(screen.queryByText(/Private details|Triage Queue|Outstanding invoices|Chronicle/i)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'View Profile' }));
  expect(router.state.location).toMatchObject({ pathname: '/patients/opaque/profile', search: '' });
});

it('opens canonical registration directly on arrival', () => {
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
  dashboard.mockReturnValue({ data: {} });
  const router = renderDashboard();
  fireEvent.click(screen.getByRole('button', { name: 'Register Patient' }));
  expect(router.state.location.pathname).toBe('/patients/find-or-register');
});

it('opens a selected clinic from a deep link without fetching arrivals and restores arrivals on tab change', async () => {
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
  dashboard.mockReturnValue({ data: { check_in_queue: [appointment] } });
  const router = renderDashboard('/?tab=waiting-room&clinic=clinic-1');
  expect(await screen.findByText('Clinic waiting room')).toBeVisible();
  expect(screen.queryByText(appointment.patient_name)).not.toBeInTheDocument();
  expect(dashboard).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
  fireEvent.mouseDown(screen.getByRole('tab', { name: /arrivals/ }), { button: 0 });
  expect(screen.getByRole('button', { name: 'Check In' })).toBeVisible();
  expect(router.state.location.search).toBe('?clinic=clinic-1');
  expect(dashboard).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true }));
});

it('hides write controls for a read-only receptionist', () => {
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
  user.adminAccess.capabilities = ['appointment.view', 'patient.demographics.view'];
  dashboard.mockReturnValue({ data: { check_in_queue: [appointment] } });
  renderDashboard();
  expect(screen.getByRole('button', { name: 'View Details' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Register Patient' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Check In' })).not.toBeInTheDocument();
});

it('does not mount the waiting room or read appointments without a scheduling grant', () => {
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
  user.adminAccess.capabilities = ['patient.demographics.view', 'patient.create'];
  dashboard.mockReturnValue({ data: { check_in_queue: [appointment] } });
  renderDashboard('/?tab=waiting-room');
  expect(screen.queryByRole('tab', { name: 'Waiting rooms' })).not.toBeInTheDocument();
  expect(screen.queryByText(appointment.patient_name)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Register Patient' })).toBeVisible();
  expect(dashboard).toHaveBeenCalledWith(expect.objectContaining({
    reads: { appointments: false, patients: true, billing: false },
  }));
});

it('keeps a missing patient identifier from triggering the mutation and avoids false registration claims', () => {
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
  dashboard.mockReturnValue({ data: { check_in_queue: [{ ...appointment, patient_id: null }], recent_registrations: [{ id: 'synthetic' }] } });
  renderDashboard();
  expect(screen.getByRole('button', { name: 'Check In' })).toBeDisabled();
  expect(screen.queryByText(/last 24 hours/i)).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Active Patients' })).toBeVisible();
});

it('keeps a single heading and one loading announcement while records are pending', () => {
  dashboard.mockReturnValue({ isLoading: true, isFetching: true });
  renderDashboard();
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  expect(screen.getByRole('status')).toHaveTextContent('Loading reception dashboard');
  expect(screen.queryByText(/No appointments/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Register Patient' })).toBeEnabled();
});

it('keeps authorized registration and retry available without displaying raw errors or old rows', () => {
  const refetch = vi.fn();
  dashboard.mockReturnValue({ error: new Error('Internal detail'), refetch, data: { check_in_queue: [appointment] } });
  renderDashboard();
  expect(screen.getByRole('alert')).toHaveTextContent('Reception dashboard unavailable');
  expect(screen.queryByText('Internal detail')).not.toBeInTheDocument();
  expect(screen.queryByText(appointment.patient_name)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Register Patient' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(refetch).toHaveBeenCalledOnce();
});

it('keeps scheduling context out of the URL and page title', async () => {
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
  dashboard.mockReturnValue({ data: { recent_registrations: [
    { id: 'synthetic', full_name: appointment.patient_name, mrn: appointment.patient_mrn },
  ] } });
  const router = renderDashboard();
  await waitFor(() => expect(document.title).toBe('Reception Dashboard | Ossal'));
  fireEvent.click(screen.getByRole('button', { name: 'Schedule Appointment' }));
  expect(router.state.location).toMatchObject({
    pathname: '/appointments/create', search: '', state: { patientId: 'synthetic' },
  });
});
