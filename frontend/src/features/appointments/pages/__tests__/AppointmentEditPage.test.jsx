import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, MemoryRouter, Route, RouterProvider, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';

import { appointmentsApi } from '../../api';
import { seriesApi } from '../../series/api';
import { appointmentKeys } from '../../hooks/useAppointmentQueries';
import AppointmentList from '../../components/appointment-list/AppointmentList';
import AppointmentEditPage from '../AppointmentEditPage';
import AppointmentDetailPage from '../AppointmentDetailPage';

const actor = vi.hoisted(() => ({
  adminAccess: { capabilities: [] },
  accessContext: { features: ['appointments'], patient_visibility: ['demographics'] },
}));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: actor }) }));
vi.mock('@/contexts/ReadOnlyModeContext', () => ({ useReadOnlyMode: () => ({ isReadOnly: false }) }));
vi.mock('@/components/patients/PatientContextPanel', () => ({ default: () => null }));
vi.mock('../../api', () => ({
  appointmentsApi: { getAppointments: vi.fn(), getAppointment: vi.fn(), getAvailableSlots: vi.fn(), updateAppointment: vi.fn() },
}));
vi.mock('../../series/api', () => ({ seriesApi: { get: vi.fn() } }));
vi.mock('@/shared/hooks/usePageMeta', () => ({ usePageMeta: () => null }));
vi.mock('@/features/appointments/components/AppointmentForm', () => ({ default: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const at = time => new Date('2099-03-03T' + time + ':00').toISOString();
const original = {
  id: 'first', patient_id: 'synthetic', clinic_session_id: 'morning', status: 'booked',
  patient_name: 'Test patient', patient_mrn: 'Synthetic record',
  start: at('09:00'), end: at('09:30'), start_time: at('09:00'), end_time: at('09:30'),
};
const updated = {
  ...original, start: at('08:30'), end: at('09:00'), start_time: at('08:30'), end_time: at('09:00'),
};
const slot = (start, end) => ({
  id: start, session_id: 'morning', start: at(start), end: at(end),
  capacity: { remaining: 5 }, status: 'free',
});
const previousConfig = window.__HMS_RUNTIME_CONFIG__;
let client;

function renderRoute() {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/appointments/first']}>
        <Routes>
          <Route path="/appointments/:id" element={<AppointmentDetailPage />} />
          <Route path="/appointments/:id/edit" element={<AppointmentEditPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 300_000 } } });
  actor.adminAccess.capabilities = ['patient.demographics.view', 'appointment.view', 'appointment.manage'];
  appointmentsApi.getAppointments.mockResolvedValue([original]);
  appointmentsApi.getAppointment.mockResolvedValue(original);
  appointmentsApi.getAvailableSlots.mockResolvedValue([slot('08:30', '09:00'), slot('09:00', '09:30')]);
  appointmentsApi.updateAppointment.mockResolvedValue(updated);
});

afterEach(() => {
  client.clear();
  window.__HMS_RUNTIME_CONFIG__ = previousConfig;
});

describe('appointment rescheduling', () => {
  it('reschedules in a non-modal panel without leaving the filtered appointments list', async () => {
    const router = createMemoryRouter([
      { path: '/appointments', element: <AppointmentList /> },
    ], { initialEntries: ['/appointments?tab=schedule'] });
    render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
    const trigger = await screen.findByRole('button', { name: 'Reschedule' });
    trigger.focus();
    fireEvent.click(trigger);
    const panel = await screen.findByRole('dialog', { name: 'Edit Appointment' });
    expect(panel).not.toHaveAttribute('aria-modal', 'true');
    expect(screen.getByRole('textbox', { name: 'Search appointments' })).toBeEnabled();
    fireEvent.click(await screen.findByRole('button', { name: /8:30 AM -/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(router.state.location).toMatchObject({ pathname: '/appointments', search: '?tab=schedule' });
    expect(appointmentsApi.updateAppointment).toHaveBeenCalledTimes(1);
    expect(appointmentsApi.getAppointments).toHaveBeenCalledTimes(2);
  });

  it('denies write controls on the list and detail for readers', async () => {
    actor.adminAccess.capabilities = ['patient.demographics.view', 'appointment.view'];
    const view = renderRoute();
    await screen.findByText(/9:00 AM - 9:30 AM/);
    expect(screen.queryByRole('button', { name: /^(Edit|Check In|Cancel Appointment)$/ })).toBeNull();
    view.unmount();
    render(<QueryClientProvider client={client}><MemoryRouter><AppointmentList /></MemoryRouter></QueryClientProvider>);
    await screen.findByRole('button', { name: 'View' });
    expect(screen.queryByRole('button', { name: 'Reschedule' })).toBeNull();
    expect(appointmentsApi.getAvailableSlots).not.toHaveBeenCalled();
  });

  it('returns keyboard focus to Edit when Escape closes the panel', async () => {
    renderRoute();
    const edit = await screen.findByRole('button', { name: 'Edit' });
    edit.focus();
    fireEvent.click(edit);
    const dialog = await screen.findByRole('dialog', { name: 'Edit Appointment' });
    expect(dialog).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(edit).toHaveFocus();
    expect(appointmentsApi.updateAppointment).not.toHaveBeenCalled();
  });

  it('retains the appointment details while editing and guards against accidental dismissal during save', async () => {
    const pending = Promise.withResolvers();
    appointmentsApi.updateAppointment.mockReturnValue(pending.promise);
    renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(screen.getByText(/9:00 AM - 9:30 AM/)).toBeVisible();
    fireEvent.click(await screen.findByRole('button', { name: /8:30 AM -/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await screen.findByRole('button', { name: 'Saving...' });
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeVisible();
    pending.resolve(updated);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('renders the confirmed time immediately and invalidates the session and list, without an extra detail read', async () => {
    const sessionKey = ['scheduling', 'sessions', { limit: 50 }];
    const listKey = appointmentKeys.list({ limit: 25 });
    client.setQueryData(sessionKey, []);
    client.setQueryData(listKey, []);
    renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.click(await screen.findByRole('button', { name: /8:30 AM -/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: 'Edit' })).toBeVisible();
    expect(screen.getByText(/8:30 AM - 9:00 AM/)).toBeVisible();
    expect(appointmentsApi.getAppointment).toHaveBeenCalledTimes(1);
    expect(appointmentsApi.updateAppointment).toHaveBeenCalledWith('first', { start_time: updated.start, end_time: updated.end }, { expectedPatientId: original.patient_id });
    expect(seriesApi.get).not.toHaveBeenCalled();
    expect(appointmentsApi.getAvailableSlots).toHaveBeenCalledTimes(1);
    expect(client.getQueryState(sessionKey).isInvalidated).toBe(true);
    expect(client.getQueryState(listKey).isInvalidated).toBe(true);
  });

  it('does not request slots for the just-saved time while detail navigation is pending', async () => {
    const detail = Promise.withResolvers();
    const router = createMemoryRouter([
      { path: '/appointments/:id/edit', element: <AppointmentEditPage /> },
      { path: '/appointments/:id', loader: () => detail.promise, element: <AppointmentDetailPage /> },
    ], { initialEntries: ['/appointments/first/edit'] });
    render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
    fireEvent.click(await screen.findByRole('button', { name: /8:30 AM -/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    // The saved time has been published, but the outgoing editor remains mounted.
    await screen.findByText(/2099 8:30 AM/);
    expect(router.state.navigation.state).toBe('loading');
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    detail.resolve(null);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(appointmentsApi.getAvailableSlots).toHaveBeenCalledTimes(1);
    expect(appointmentsApi.getAppointment).toHaveBeenCalledTimes(1);
  });

  it('excludes overlapping active group bookings while permitting adjacent and cancelled times', async () => {
    appointmentsApi.getAppointment.mockResolvedValue({ ...original, series_id: 'group' });
    seriesApi.get.mockResolvedValue({
      patient_id: original.patient_id,
      appointments: [
        { id: 'first', status: 'scheduled', starts_at: original.start, ends_at: original.end },
        { id: 'second', status: 'scheduled', starts_at: at('10:00'), ends_at: at('10:30') },
        { id: 'third', status: 'cancelled', starts_at: at('10:30'), ends_at: at('11:00') },
      ],
    });
    appointmentsApi.getAvailableSlots.mockResolvedValue([
      slot('09:30', '10:00'), slot('10:00', '10:30'), slot('10:15', '10:45'), slot('10:30', '11:00'),
    ]);
    renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    expect(await screen.findByRole('button', { name: /9:30 AM -/ })).toBeVisible();
    expect(screen.getByRole('button', { name: /10:30 AM -/ })).toBeVisible();
    expect(screen.queryByRole('button', { name: /10:(00|15) AM -/ })).toBeNull();
    expect(seriesApi.get).toHaveBeenCalledWith('group', { signal: expect.any(AbortSignal) });
  });

  it('keeps slots unavailable on a mismatched group until a fresh matching read', async () => {
    appointmentsApi.getAppointment.mockResolvedValue({ ...original, series_id: 'group' });
    seriesApi.get.mockResolvedValueOnce({ patient_id: 'other' })
      .mockResolvedValueOnce({ patient_id: original.patient_id, appointments: [{ id: original.id }] });
    renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const retry = await screen.findByRole('button', { name: 'Refresh times' });
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
    fireEvent.click(retry);
    expect(await screen.findByRole('button', { name: /8:30 AM -/ })).toBeVisible();
    expect(appointmentsApi.updateAppointment).not.toHaveBeenCalled();
  });

  it('does not announce success or publish an unconfirmed update when the saved time differs', async () => {
    appointmentsApi.updateAppointment.mockRejectedValue(new Error('The new time could not be confirmed.'));
    renderRoute();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.click(await screen.findByRole('button', { name: /8:30 AM -/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/could not be confirmed/)));
    expect(toast.success).not.toHaveBeenCalled();
    expect(appointmentsApi.updateAppointment).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { name: 'Edit Appointment' })).toBeVisible();
  });
});
