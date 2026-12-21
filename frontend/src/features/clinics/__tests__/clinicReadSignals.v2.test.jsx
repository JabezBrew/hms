import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WalkInCheckInDialog } from '../components/WalkInCheckInDialog';
import ClinicWaitingRoomPage, { ClinicWaitingRoomPanel } from '../pages/ClinicWaitingRoomPage';
import { TriageAssignDialog } from '@/components/visits/TriageAssignDialog';
import { appointmentsApi } from '@/features/appointments/api';
import { clinicsApi } from '@/features/clinics/api';

const adminHookState = vi.hoisted(() => ({
  departments: { data: [], isLoading: false },
  onDuty: { data: [], isLoading: false },
}));
const visitHookState = vi.hoisted(() => ({
  user: { role: 'admin' },
  waitingRoom: [],
}));

vi.mock('@/components/layout/layout', () => ({
  Layout: ({ children }) => <div>{children}</div>,
}));

vi.mock('@/components/ui/select', () => ({
  Select: ({ onValueChange }) => (
    <select
      data-testid="select-control"
      onClick={() => onValueChange?.('dept-1')}
      onChange={() => onValueChange?.('dept-1')}
    >
      <option value="dept-1">Department</option>
    </select>
  ),
  SelectContent: ({ children }) => <div>{children}</div>,
  SelectItem: ({ children, value }) => <div data-value={value}>{children}</div>,
  SelectTrigger: ({ children }) => <button type="button">{children}</button>,
  SelectValue: ({ placeholder }) => <span>{placeholder}</span>,
}));

vi.mock('@/lib/auth', () => ({
  useAuth: () => ({
    facilityCode: 'HMS',
    user: visitHookState.user,
  }),
}));

vi.mock('@/hooks/useVisitQueries', () => ({
  useWaitingRoom: () => ({
    data: visitHookState.waitingRoom,
    isLoading: false,
    refetch: vi.fn(),
    isFetching: false,
  }),
  useVisit: () => ({
    data: null,
    isLoading: false,
  }),
  useTriageActions: () => ({
    assignToClinic: {
      mutate: vi.fn(),
      isPending: false,
    },
  }),
  useVisitActions: () => ({
    callPatient: { mutate: vi.fn(), isPending: false },
    startConsultation: { mutate: vi.fn(), isPending: false },
    checkout: { mutate: vi.fn(), isPending: false },
    markNoShow: { mutate: vi.fn(), isPending: false },
  }),
}));

vi.mock('@/features/admin/hooks', () => ({
  useDepartments: () => adminHookState.departments,
  useRosterOnDutyDepartment: () => adminHookState.onDuty,
}));

vi.mock('@/features/clinics/api', () => ({
  clinicsApi: {
    get: vi.fn(),
    list: vi.fn(),
  },
  clinicWalkInApi: {
    checkIn: vi.fn(),
  },
}));

vi.mock('@/features/appointments/api', () => ({
  appointmentsApi: {
    getAppointmentTypes: vi.fn(),
  },
}));

vi.mock('@/lib/api/staff', () => ({
  staffApi: {
    getPractitioners: vi.fn(),
  },
}));

function VisitTarget() {
  const { pathname, search } = useLocation();
  return <output>{pathname}{search}</output>;
}

function renderWithQuery(ui, route = '/') {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        gcTime: 0,
        retry: false,
      },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('clinic Rust V2 read callers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    visitHookState.user = { role: 'admin' };
    clinicsApi.get.mockResolvedValue({
      id: 'clinic-1',
      name: 'General Clinic',
      department: { name: 'OPD' },
    });
    clinicsApi.list.mockResolvedValue([]);
    appointmentsApi.getAppointmentTypes.mockResolvedValue([]);
    adminHookState.departments = { data: [], isLoading: false };
    adminHookState.onDuty = { data: [], isLoading: false };
    visitHookState.waitingRoom = [];
  });

  afterEach(() => {
    delete window.__HMS_RUNTIME_CONFIG__;
  });

  it.each([true, false])('uses active clinic context for walk-in and queue actions when appointment management is %s', async (manage) => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    visitHookState.user = {
      role: 'receptionist',
      accessContext: { features: ['patients', 'appointments', 'encounters'], patient_visibility: ['demographics'] },
      adminAccess: { capabilities: ['appointment.view', 'patient.demographics.view', ...(manage ? ['appointment.manage'] : [])] },
    };
    visitHookState.waitingRoom = [{
      id: 'visit-a', visit_status: 'waiting', patient_id: 'patient-a', patient_name: 'Synthetic visit',
    }, {
      id: 'visit-b', visit_status: 'called', patient_id: 'patient-b', patient_name: 'Synthetic arrival',
    }];
    renderWithQuery(<ClinicWaitingRoomPanel clinicId="clinic-1" clinic={{ id: 'clinic-1', name: 'General Clinic' }} />);
    expect(screen.getByRole('heading', { name: 'General Clinic Waiting Room', level: 2 })).toBeVisible();
    expect(clinicsApi.get).not.toHaveBeenCalled();
    const registration = screen.queryByRole('link', { name: 'Register / Walk-In' });
    if (manage) {
      expect(registration).toHaveAttribute('href', '/patients/find-or-register?intent=outpatient&clinic_id=clinic-1');
      expect(screen.getByRole('button', { name: 'Room Patient' })).toBeEnabled();
    } else {
      expect(registration).toBeNull();
      expect(screen.queryByRole('button', { name: 'Room Patient' })).toBeNull();
    }
    expect(screen.queryByRole('button', { name: /Start Consultation|Add Note|Record Vitals/ })).toBeNull();
  });

  it('takes reception directly to Profile without a clinical visit or clinical actions', () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    visitHookState.user = {
      role: 'receptionist',
      accessContext: {
        facility_id: 'facility', features: ['patients', 'appointments', 'encounters', 'nursing'],
        patient_visibility: ['demographics', 'full_clinical'],
      },
      adminAccess: { capabilities: ['appointment.view', 'patient.demographics.view', 'encounter.manage',
        'nursing.task.manage', 'clinical_documentation.view', 'clinical_documentation.manage'] },
    };
    visitHookState.waitingRoom = [{
      id: 'visit', visit_status: 'called', patient_id: 'opaque', patient_name: 'Synthetic arrival',
      encounter_id: 'private-encounter', notes: 'Private note', diagnosis: 'Private diagnosis',
    }];
    renderWithQuery(
      <Routes>
        <Route path="/" element={<ClinicWaitingRoomPanel clinicId="clinic-1" clinic={{ id: 'clinic-1', name: 'General Clinic' }} />} />
        <Route path="/patients/:id/profile" element={<VisitTarget />} />
      </Routes>,
    );
    expect(screen.queryByText(/Start Consultation|Private|Add Note|Record Vitals/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Synthetic arrival' }));
    expect(screen.getByRole('status').textContent).toBe('/patients/opaque/profile');
  });

  it('preserves the selected clinic and visit on the standalone clinical queue', async () => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    visitHookState.user = {
      id: 'clinician',
      role: 'doctor',
      accessContext: {
        facility_id: 'facility-a',
        active_profile: 'hospital',
        features: ['patients', 'appointments', 'encounters'],
        patient_visibility: ['demographics', 'full_clinical'],
      },
      adminAccess: { capabilities: [
        'appointment.view', 'appointment.manage', 'patient.demographics.view', 'encounter.manage',
        'clinical_documentation.view', 'clinical_documentation.manage',
      ] },
    };
    visitHookState.waitingRoom = [{
      id: 'visit-a', visit_status: 'called', patient_id: 'patient-a', encounter_id: 'encounter-a', patient_name: 'Synthetic visit',
    }];
    renderWithQuery(
      <Routes>
        <Route path="/clinics/:clinicId/waiting-room" element={<ClinicWaitingRoomPage />} />
        <Route path="/patients/:id" element={<VisitTarget />} />
      </Routes>,
      '/clinics/clinic-1/waiting-room?visit=visit-a',
    );
    expect(await screen.findByRole('link', { name: 'Register / Walk-In' })).toHaveAttribute('href', '/patients/find-or-register?intent=outpatient&clinic_id=clinic-1');
    expect(screen.getByRole('heading', { level: 1, name: 'General Clinic Waiting Room' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Start Consultation' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Record Vitals' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add Note' }));
    expect(screen.getByRole('status')).toHaveTextContent('/patients/patient-a?action=add_note&visit=encounter-a');
  });

  it('threads React Query AbortSignal into clinic waiting room detail reads', async () => {
    renderWithQuery(
      <Routes>
        <Route path="/clinics/:clinicId/waiting-room" element={<ClinicWaitingRoomPage />} />
      </Routes>,
      '/clinics/clinic-1/waiting-room',
    );

    await waitFor(() => {
      expect(clinicsApi.get).toHaveBeenCalledWith('clinic-1', {
        signal: expect.any(AbortSignal),
      });
    });
  });

  it('retries the clinic details request after a failed clinic lookup', async () => {
    clinicsApi.get.mockRejectedValueOnce(new Error('Temporary lookup failure'));
    renderWithQuery(
      <Routes>
        <Route path="/clinics/:clinicId/waiting-room" element={<ClinicWaitingRoomPage />} />
      </Routes>,
      '/clinics/clinic-1/waiting-room',
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('General Clinic Waiting Room')).toBeVisible();
    expect(clinicsApi.get).toHaveBeenCalledTimes(2);
  });

  it.each([['waiting', 1], ['called', 1], ['ready_checkout', 1], ['in_consultation', 0]])(
    'counts only the cards shown for %s alongside visits already in care',
    async (status, expected) => {
      visitHookState.waitingRoom = [status, 'in_triage', 'triaged', 'on_hold', 'in_consultation'].map((visit_status, index) => ({
        id: `visit-${index}`,
        visit_id: `visit-${index}`,
        patient_name: 'Synthetic visit',
        queue_number: index + 1,
        visit_status,
        checked_in_at: '2026-01-01T10:00:00Z',
      }));
      renderWithQuery(
        <Routes>
          <Route path="/clinics/:clinicId/waiting-room" element={<ClinicWaitingRoomPage />} />
        </Routes>,
        '/clinics/clinic-1/waiting-room',
      );
      const heading = await screen.findByRole('heading', { name: 'Visits shown' });
      expect(heading.parentElement.parentElement).toHaveTextContent(`${expected}Visits shown`);
      expect(screen.queryAllByRole('article', { name: 'Synthetic visit' })).toHaveLength(expected);
      if (!expected) expect(screen.getByText('No patients in waiting room')).toBeVisible();
    },
  );

  it('marks the targeted waiting-room visit from Omni Search route params', async () => {
    visitHookState.waitingRoom = [
      {
        id: 'visit-1',
        visit_id: 'visit-1',
        encounter_id: 'visit-1',
        patient_id: 'patient-1',
        patient_name: 'Patient One',
        queue_number: 1,
        visit_status: 'waiting',
        checked_in_at: '2026-01-01T10:00:00Z',
      },
      {
        id: 'visit-2',
        visit_id: 'visit-2',
        encounter_id: 'visit-2',
        patient_id: 'patient-2',
        patient_name: 'Patient Two',
        patient_mrn: 'SYNTHETIC-02',
        queue_number: 2,
        visit_status: 'called',
        checked_in_at: '2026-01-01T10:05:00Z',
      },
    ];

    renderWithQuery(
      <Routes>
        <Route path="/clinics/:clinicId/waiting-room" element={<ClinicWaitingRoomPage />} />
      </Routes>,
      '/clinics/clinic-1/waiting-room?visit=visit-2',
    );

    expect(await screen.findByText(/Patient Two/)).toBeInTheDocument();
    const target = document.querySelector('[data-omni-target="true"]');
    expect(target).toHaveTextContent('Patient Two');
    expect(target).toHaveTextContent('SYNTHETIC-02');
    expect(screen.getByRole('button', { name: 'Start Consultation' })).toBeVisible();
  });

  it('threads React Query AbortSignal into triage assignment lookup reads', async () => {
    renderWithQuery(
      <TriageAssignDialog
        open
        onClose={vi.fn()}
        entry={{
          id: 'triage-1',
          priority: 'routine',
          patient_name: 'Patient One',
          reason: 'Review',
        }}
        onSuccess={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(clinicsApi.list).toHaveBeenCalledWith(
        { accepts_walk_ins: true },
        { signal: expect.any(AbortSignal) },
      );
      expect(appointmentsApi.getAppointmentTypes).toHaveBeenCalledWith({
        signal: expect.any(AbortSignal),
      });
    });
  });

  it('threads React Query AbortSignal into walk-in clinic lookup reads', async () => {
    adminHookState.departments = {
      data: [
        {
          id: 'dept-1',
          name: 'Outpatient Department',
          unit_type_code: 'department',
          unit_category: 'clinical',
        },
      ],
      isLoading: false,
    };
    adminHookState.onDuty = {
      data: [
        {
          duty_type_category: 'clinic',
          clinic_id: 'clinic-1',
          clinic_name: 'General Clinic',
        },
      ],
      isLoading: false,
    };
    clinicsApi.list.mockResolvedValue([
      {
        id: 'clinic-1',
        name: 'General Clinic',
        booking_mode: 'clinic_pool',
        accepts_walk_ins: true,
      },
    ]);

    renderWithQuery(
      <WalkInCheckInDialog
        open
        onOpenChange={vi.fn()}
        patientId="patient-1"
        onSuccess={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('select-control'));

    await waitFor(() => {
      expect(clinicsApi.list).toHaveBeenCalledWith(
        { is_active: true, department: 'dept-1' },
        { signal: expect.any(AbortSignal) },
      );
    });
  });
});
