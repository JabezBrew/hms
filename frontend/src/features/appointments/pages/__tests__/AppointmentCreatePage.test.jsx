import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import AppointmentCreatePage from '../AppointmentCreatePage';
import { appointmentCreateFormSchema } from '../appointment-create/appointmentCreateUtils';
import { AvailabilitySlotsPanel } from '../../components/doctor-availability-calendar/AvailabilitySlotsPanel';
import { SeriesSlotPicker } from '../../series/SeriesSlotPicker';

const fixtures = vi.hoisted(() => ({
  patients: [
    { id: 'person-a', name: 'Synthetic Match', medical_record_number: 'TEST-A', date_of_birth: '1990-01-03' },
    { id: 'person-b', name: 'Synthetic Match', medical_record_number: 'TEST-B', date_of_birth: '1992-02-02' },
  ],
  create: vi.fn(),
  slots: [
    { id: 'window', start: '2000-01-01T08:00:00Z', end: '2000-01-01T12:00:00Z', session_id: 's', mode: 'capacity_block', session_name: 'Clinic', capacity: { max: 20, remaining: 20 } },
    { id: 'blocked', start: '2090-01-01T11:30:00Z', end: '2090-01-01T12:00:00Z', session_id: 't', status: 'busy-unavailable', capacity: { max: 20, remaining: 20 } },
  ],
}));

vi.mock('@/shared/hooks/usePageMeta', () => ({ usePageMeta: () => null }));
vi.mock('@/features/appointments/api', () => ({ appointmentsApi: { createAppointment: fixtures.create } }));
vi.mock('@/features/appointments/hooks', () => ({
  useAppointmentTypes: () => ({ data: [{ id: 'service-a', name: 'Review', is_active: true, duration_minutes: 30 }] }),
}));
vi.mock('@/features/patients/api', () => ({
  patientsApi: {
    searchPatients: async () => fixtures.patients,
    getPatient: async () => fixtures.patients[0],
  },
}));
vi.mock('@/hooks/useOrganization', () => ({
  useClinics: () => ({ data: [{ id: 'clinic-a', name: 'Clinic', booking_mode: 'clinic_pool' }] }),
}));
vi.mock('../../services/useSelectedService', () => ({ useSelectedService: () => ({ ready: true }) }));
vi.mock('../../series/SeriesBookingEntry', () => ({ SeriesBookingEntry: () => null }));
vi.mock('../../series/hooks', () => ({ useSeriesSlots: () => ({ data: fixtures.slots }) }));
vi.mock('../../components/DoctorAvailabilityCalendar', () => ({
  default: ({ onSlotSelect, onDateChange }) => (
    <>
      <button type="button" onClick={() => onSlotSelect(fixtures.slots[0])}>Pick window</button>
      <button type="button" onClick={onDateChange}>Change day</button>
    </>
  ),
}));

function renderBooking(state) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/profile', { pathname: '/appointments/create', state }]}>
        <Routes>
          <Route path="/profile" element={<div>Profile origin</div>} />
          <Route path="/appointments" element={<div>Schedules</div>} />
          <Route path="/appointments/booking-a" element={<div>Saved appointment</div>} />
          <Route path="/appointments/create" element={<AppointmentCreatePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

afterEach(cleanup);

it('distinguishes duplicate names in options and after selection, clearing without submitting', async () => {
  const user = userEvent.setup();
  renderBooking();
  const patient = screen.getByRole('textbox', { name: 'Patient' });
  fireEvent.change(patient, { target: { value: 'synthetic' } });
  await screen.findByRole('option', { name: /Synthetic Match.*TEST-A.*1990-01-03/ });
  await user.click(screen.getByRole('option', { name: /Synthetic Match.*TEST-B.*1992-02-02/ }));
  expect(patient).toHaveValue('Synthetic Match');
  expect(patient).toHaveAccessibleDescription(/TEST-B.*1992-02-02/);
  expect(screen.getByText(/Synthetic Match · MRN TEST-B/)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Clear' }));
  expect(patient).toHaveValue('');
  expect(screen.queryByText(/TEST-B/)).toBeNull();
  expect(screen.queryByText('Please select a patient')).toBeNull();
  expect(fixtures.create).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByText('Schedules')).toBeVisible();
});

it('returns a profile-originated booking to the profile when cancelled', async () => {
  renderBooking({ patientId: 'person-a', fromPatientProfile: true });
  await screen.findByText(/Synthetic Match · MRN TEST-A/);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByText('Profile origin')).toBeVisible();
});

it('confirms the patient and elapsed window, clears hidden dates and books only the visible choice', async () => {
  fixtures.create.mockResolvedValueOnce({ id: 'booking-a' });
  const user = userEvent.setup();
  renderBooking({ patientId: 'person-a', clinicId: 'clinic-a', appointmentTypeId: 'service-a' });
  await screen.findByText(/Synthetic Match · MRN TEST-A/);
  const submit = screen.getByRole('button', { name: 'Schedule Appointment' });
  await user.click(screen.getByText('Pick window'));
  expect(screen.getByText(/already passed/)).toBeVisible();
  expect(submit).toBeEnabled();
  await user.click(screen.getByText('Change day'));
  expect(submit).toBeDisabled();
  expect(screen.queryByText(/already passed/)).toBeNull();
  await user.click(screen.getByText('Pick window'));
  await user.click(submit);
  await screen.findByText('Saved appointment');
  expect(fixtures.create).toHaveBeenCalledOnce();
  expect(fixtures.create).toHaveBeenCalledWith(expect.objectContaining({
    patient: 'person-a', clinic: 'clinic-a', appointment_type: 'service-a',
    starts_at: fixtures.slots[0].start, ends_at: fixtures.slots[0].end,
  }));
});

it.each([null, ''])('uses a human-readable validation message for a cleared patient (%s)', patientId => {
  const result = appointmentCreateFormSchema.safeParse({ patientId, clinicId: 'clinic', appointmentTypeId: 'service' });
  expect(result.error.issues[0].message).toBe('Please select a patient');
});

it('labels ended capacity windows, keeps blocked slots disabled and distinguishes future-only series', () => {
  const single = render(<AvailabilitySlotsPanel
    capacitySummary={{ totalRemaining: 20, totalBooked: 0 }}
    selectedDate={new Date()}
    selectedSlotId="window"
    selectedDateSlots={fixtures.slots}
  />);
  expect(screen.getByRole('button', { name: /20\/20 left.*Session window.*Already ended/ })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: /Blocked/ })).toBeDisabled();
  single.unmount();
  render(<SeriesSlotPicker context={{}} rows={[]} />);
  expect(screen.getByRole('button', { name: /Choose a future time/ })).toBeDisabled();
});
