import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import ReceptionistDashboard from './ReceptionistDashboard';

const appointment = {
  id: 'visit-1', patient_id: 'patient-1', clinic_id: 'clinic-1', patient_name: 'Synthetic Patient',
  patient_mrn: 'SYNTH', start_time: '2026-12-17T08:00:00Z', status: 'scheduled',
};
const mutate = vi.fn();
const dashboard = vi.fn();
vi.mock('@/lib/auth', () => ({ useAuth: () => ({
  facilityCode: 'TEST',
  user: {
    adminAccess: { capabilities: ['appointment.view', 'appointment.manage', 'patient.demographics.view'] },
    accessContext: { features: ['appointments'], patient_visibility: ['demographics'] },
  },
}) }));
vi.mock('@/components/layout/layout', () => ({ Layout: ({ children }) => children }));
vi.mock('@/features/dashboards/hooks', () => ({
  useDashboardModuleGates: () => ({ hasFeatureMap: true, patientRegistrationEnabled: true, appointmentsEnabled: true }),
  useReceptionDashboardLiveUpdates: () => ({ isConnected: false }),
  useReceptionistDashboard: () => dashboard(),
  useDashboardActions: () => ({ checkInPatient: { mutate } }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('checks in the selected patient with the listed appointment and clinic identifiers', () => {
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
  dashboard.mockReturnValue({ data: { check_in_queue: [appointment], todays_appointments: [appointment] } });
  render(<MemoryRouter><ReceptionistDashboard /></MemoryRouter>);
  expect(screen.getByText(/up to 50 appointments/i)).toBeVisible();
  const action = screen.getByRole('button', { name: 'Check In' });
  expect(action).toHaveAccessibleDescription('Synthetic Patient SYNTH');
  fireEvent.click(action);
  expect(mutate).toHaveBeenCalledWith({ appointmentId: 'visit-1', patientId: 'patient-1', clinicId: 'clinic-1' });
});

it('keeps a missing patient identifier from triggering the mutation and avoids false registration claims', () => {
  vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
  dashboard.mockReturnValue({ data: { check_in_queue: [{ ...appointment, patient_id: null }], recent_registrations: [{ id: 'synthetic' }] } });
  render(<MemoryRouter><ReceptionistDashboard /></MemoryRouter>);
  expect(screen.getByRole('button', { name: 'Check In' })).toBeDisabled();
  expect(screen.queryByText(/last 24 hours/i)).not.toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Active Patients' })).toBeVisible();
});
