import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { referralsApi } from '@/features/referrals/api';
import { AuthContext } from '@/lib/auth/AuthContext';
import AppointmentsPage from '../AppointmentsPage';

vi.mock('@/features/appointments/components/AppointmentList', () => ({
  default: () => <div>Appointment list</div>,
}));

vi.mock('@/features/appointments/components/BookableServicesPanel', () => ({
  default: () => <div>Bookable services</div>,
}));

vi.mock('@/features/appointments/components/SchedulingTemplatesPanel', () => ({
  default: () => <div>Scheduling templates</div>,
}));

const useSchedulingSessionsMock = vi.fn((params = {}) => ({
  data: params.clinic_id === 'clinic-target'
    ? [
      {
        id: 'session-target',
        clinic_id: 'clinic-target',
        name: 'Target Clinic Morning',
        starts_at: '2026-06-04T09:00:00Z',
        ends_at: '2026-06-04T12:00:00Z',
        mode: 'capacity_block',
        capacity: 12,
        booked_count: 2,
        remaining_capacity: 10,
      },
    ]
    : [
      {
        id: 'session-other',
        clinic_id: 'clinic-other',
        name: 'Other Clinic Morning',
        starts_at: '2026-06-04T09:00:00Z',
        ends_at: '2026-06-04T12:00:00Z',
        mode: 'capacity_block',
        capacity: 10,
        booked_count: 1,
        remaining_capacity: 9,
      },
    ],
  isLoading: false,
}));

vi.mock('@/features/appointments/hooks', () => ({
  useCreateSchedulingException: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useCreateSchedulingSession: () => ({ isPending: false, mutateAsync: vi.fn() }),
  useSchedulingExceptions: () => ({ data: [], isLoading: false }),
  useSchedulingServices: () => ({ data: [], isLoading: false }),
  useSchedulingSessions: (params) => useSchedulingSessionsMock(params),
}));

vi.mock('@/features/clinics/api', () => ({
  clinicsApi: {
    list: vi.fn(() => Promise.resolve([
      { id: 'clinic-target', name: 'Target Clinic' },
    ])),
  },
}));

vi.mock('@/features/referrals/api', () => ({
  referralsApi: { getClinicWaitlistEntry: vi.fn(), getClinicWaitlistPage: vi.fn() },
}));

const firstWaitlistEntry = {
  id: 'wait-1',
  patient_id: 'patient-1',
  patient_name: 'First Patient',
  priority: 'routine',
  status: 'waiting',
  service: 'Medicine',
  patient_mrn: 'MRN-001',
};

const targetWaitlistEntry = {
  id: 'wait-2',
  patient_id: 'patient-2',
  patient_name: 'Target Patient',
  priority: 'urgent',
  status: 'offered',
  service: 'Surgery',
  patient_mrn: 'MRN-002',
};

beforeEach(() => {
  referralsApi.getClinicWaitlistEntry.mockReset().mockResolvedValue(targetWaitlistEntry);
  referralsApi.getClinicWaitlistPage.mockReset().mockResolvedValue({
    data: [firstWaitlistEntry, targetWaitlistEntry],
    page: { has_next: false, next_cursor: null },
  });
});

vi.mock('@/shared/hooks/usePageMeta', () => ({
  usePageMeta: () => null,
}));

function renderAppointmentsPage(initialEntry) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });

  const pageForActor = (id) => (
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={{ user: { id } }}>
        <MemoryRouter initialEntries={[initialEntry]}>
          <AppointmentsPage />
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>
  );
  const rendered = render(pageForActor('synthetic-scheduling-actor'));
  return { ...rendered, changeActor: (id) => rendered.rerender(pageForActor(id)) };
}

describe('AppointmentsPage deep links', () => {
  it('offers recovery rather than presenting a failed scheduling read as zero capacity', async () => {
    const refetch = vi.fn();
    const failed = () => ({ isError: true, refetch });
    const previous = useSchedulingSessionsMock.getMockImplementation();
    useSchedulingSessionsMock.mockImplementation(failed);
    try {
      renderAppointmentsPage('/appointments?tab=today');
      expect(await screen.findByRole('alert')).toHaveTextContent("Could not load today's capacity");
      expect(screen.getByText('Open places shown').parentElement).toHaveTextContent('—');
      await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
      expect(refetch).toHaveBeenCalledOnce();
    } finally {
      useSchedulingSessionsMock.mockImplementation(previous);
    }
  });

  it('loads an exact linked entry without requesting unrelated waitlist pages', async () => {
    const user = userEvent.setup();
    renderAppointmentsPage('/appointments?tab=waitlist&waitlist=wait-2');

    expect(await screen.findByText('Target Patient')).toBeVisible();
    expect(referralsApi.getClinicWaitlistEntry).toHaveBeenCalledWith(
      'wait-2', { signal: expect.any(AbortSignal) },
    );
    expect(referralsApi.getClinicWaitlistPage).not.toHaveBeenCalled();
    expect(document.querySelector('[data-omni-target="true"]')).toHaveTextContent('Target Patient');
    expect(screen.queryByText('First Patient')).toBeNull();

    await user.click(screen.getByRole('link', { name: 'View waitlist' }));
    expect(await screen.findByText('First Patient')).toBeVisible();
    expect(referralsApi.getClinicWaitlistPage).toHaveBeenCalledWith(
      { cursor: undefined, page_size: 50, active_only: true },
      { signal: expect.any(AbortSignal) },
    );
    expect(document.querySelector('[data-omni-target]')).toBeNull();
  });

  it('shows an unavailable exact entry without substituting an unlinked patient', async () => {
    referralsApi.getClinicWaitlistEntry.mockResolvedValue(null);
    renderAppointmentsPage('/appointments?waitlist=wait-2');

    expect(await screen.findByText('Linked waitlist entry unavailable')).toBeVisible();
    expect(screen.queryByText('First Patient')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Promote' })).toBeNull();
    expect(referralsApi.getClinicWaitlistPage).not.toHaveBeenCalled();
  });

  it('uses one active waitlist cursor at a time in the ordinary paginated view', async () => {
    referralsApi.getClinicWaitlistPage.mockImplementation(async ({ cursor }) => cursor
      ? { data: [targetWaitlistEntry], page: { has_next: false, next_cursor: null } }
      : { data: [firstWaitlistEntry], page: { has_next: true, next_cursor: 'opaque-page-two' } });
    const user = userEvent.setup();
    renderAppointmentsPage('/appointments?tab=waitlist');

    expect(await screen.findByText('First Patient')).toBeVisible();
    expect(referralsApi.getClinicWaitlistPage).toHaveBeenCalledTimes(1);
    const pagination = within(screen.getByRole('navigation', { name: 'Waitlist pages' }));
    await user.click(pagination.getByRole('button', { name: 'Next' }));

    expect(await screen.findByText('Target Patient')).toBeVisible();
    expect(screen.queryByText('First Patient')).toBeNull();
    expect(pagination.getByRole('button', { name: 'Next' })).toBeDisabled();
    expect(referralsApi.getClinicWaitlistPage).toHaveBeenNthCalledWith(
      2, { cursor: 'opaque-page-two', page_size: 50, active_only: true },
      { signal: expect.any(AbortSignal) },
    );

    await user.click(pagination.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByText('First Patient')).toBeVisible();
    expect(screen.queryByText('Target Patient')).toBeNull();
    expect(referralsApi.getClinicWaitlistEntry).not.toHaveBeenCalled();
  });

  it('shows a failed continuation as an error with a way back to the previous page', async () => {
    referralsApi.getClinicWaitlistPage.mockImplementation(async ({ cursor }) => {
      if (cursor) throw new Error('Waitlist denied');
      return { data: [firstWaitlistEntry], page: { has_next: true, next_cursor: 'opaque-page-two' } };
    });
    const user = userEvent.setup();
    renderAppointmentsPage('/appointments?tab=waitlist');

    await user.click(await screen.findByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the waitlist');
    expect(screen.queryByText('First Patient')).toBeNull();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByText('First Patient')).toBeVisible();
  });

  it('aborts the old page and starts with a fresh cursor after a scope change', async () => {
    const firstPage = { data: [firstWaitlistEntry], page: { has_next: true, next_cursor: 'old-scope-page-two' } };
    referralsApi.getClinicWaitlistPage
      .mockResolvedValueOnce(firstPage)
      .mockImplementationOnce((_filters, { signal }) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      }))
      .mockResolvedValueOnce({ data: [], page: { has_next: false, next_cursor: null } });
    const user = userEvent.setup();
    const { changeActor } = renderAppointmentsPage('/appointments?tab=waitlist');

    await user.click(await screen.findByRole('button', { name: 'Next' }));
    const [{ cursor }, { signal }] = referralsApi.getClinicWaitlistPage.mock.calls[1];
    expect(cursor).toBe('old-scope-page-two');
    expect(signal.aborted).toBe(false);

    changeActor('different-synthetic-scheduling-actor');
    expect(await screen.findByText('No active waitlist entries')).toBeVisible();
    expect(signal.aborted).toBe(true);
    expect(referralsApi.getClinicWaitlistPage.mock.calls[2][0].cursor).toBeUndefined();
    expect(screen.queryByText('First Patient')).toBeNull();
  });

  it('opens the sessions tab from a clinic target', () => {
    renderAppointmentsPage('/appointments?tab=sessions&clinic=clinic-target');

    expect(screen.getByRole('button', { name: /create session/i })).toBeInTheDocument();
    expect(useSchedulingSessionsMock).toHaveBeenCalledWith(
      expect.objectContaining({ clinic_id: 'clinic-target' }),
    );
    const target = document.querySelector('[data-omni-target="true"]');
    expect(target).toBeInTheDocument();
    expect(target).toHaveTextContent('Target Clinic Morning');
    expect(screen.queryByText('Other Clinic Morning')).not.toBeInTheDocument();
    expect(referralsApi.getClinicWaitlistPage).not.toHaveBeenCalled();
  });
});
