import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import EmergencyCareAreaPage from './EmergencyCareAreaPage';
import InpatientCareAreaPage from './InpatientCareAreaPage';
import OutpatientCareAreaPage from './OutpatientCareAreaPage';

const runtime = window.__HMS_RUNTIME_CONFIG__;
const actor = {
  role: 'nurse',
  accessContext: { patient_visibility: ['demographics'] },
};
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: actor }) }));

vi.mock('@/features/dashboards/hooks', () => ({
  useDashboardModuleGates: () => ({
    appointmentsEnabled: true,
    patientChronicleEnabled: true,
    patientRegistrationEnabled: true,
    emergencyEncountersEnabled: true,
    outpatientEncountersEnabled: true,
  }),
}));

vi.mock('@/features/ward-board/hooks', () => ({
  useWardBoardContext: () => ({
    data: {
      assigned_wards: [],
      can_view_all_wards: false,
    },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

vi.mock('@/features/wards/hooks/useWardQueries', () => ({
  useWards: () => ({
    data: {
      results: [
        {
          id: 'ward-1',
          name: 'Medical Ward',
          code: 'MW',
        },
      ],
    },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

vi.mock('@/hooks/useOrganization', () => ({
  useClinics: () => ({
    data: {
      results: [
        {
          id: 'clinic-1',
          name: 'General Clinic',
          code: 'GEN',
        },
      ],
    },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

vi.mock('@/hooks/useVisitQueries', () => ({
  useTriageQueue: () => ({
    data: { results: [] },
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
  useWaitingRoom: () => ({
    data: [],
    isLoading: false,
    error: null,
    refetch: vi.fn(),
  }),
}));

vi.mock('@/shared/hooks/usePageMeta', () => ({
  usePageMeta: () => null,
}));

function renderCareArea(ui) {
  return render(<MemoryRouter>{ui}</MemoryRouter>);
}

describe('care-area identity entry points', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    actor.accessContext.features = ['appointments', 'wards', 'admissions'];
    actor.adminAccess = { capabilities: ['patient.demographics.view', 'ward.view', 'appointment.view', 'appointment.manage', 'admission.manage'] };
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  });

  afterEach(() => {
    window.__HMS_RUNTIME_CONFIG__ = runtime;
  });

  it('keeps queues available to read-only staff without offering intake or admission work', () => {
    actor.adminAccess = { capabilities: ['patient.demographics.view', 'ward.view', 'appointment.view'] };
    renderCareArea(<><OutpatientCareAreaPage /><InpatientCareAreaPage /></>);
    expect(screen.getByRole('link', { name: 'Waiting room' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Ward Board' })).toBeVisible();
    expect(screen.queryByRole('link', { name: /Find or register/i })).toBeNull();
    expect(screen.queryByText('Admission Requests')).toBeNull();
  });

  it('routes outpatient intake to Find or Register with clinic scope', () => {
    renderCareArea(<OutpatientCareAreaPage />);

    expect(screen.getByRole('link', { name: /Find or register/i })).toHaveAttribute(
      'href',
      '/patients/find-or-register?intent=outpatient&clinic_id=clinic-1',
    );
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByRole('link', { name: 'Waiting room' })).toHaveAttribute('href', '/clinics/clinic-1/waiting-room');
  });

  it('does not silently substitute a different clinic for a stale selection', () => {
    render(<MemoryRouter initialEntries={['/care-areas/outpatient?clinic=missing']}><OutpatientCareAreaPage /></MemoryRouter>);
    expect(screen.getByRole('combobox', { name: 'Clinic' })).toBeVisible();
    expect(screen.queryByRole('link', { name: /Find or register/i })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Waiting room' })).toBeNull();
  });

  it('routes inpatient ward intake to Find or Register with ward scope', () => {
    renderCareArea(<InpatientCareAreaPage />);

    expect(screen.getByRole('link', { name: /Find or register/i })).toHaveAttribute(
      'href',
      '/patients/find-or-register?intent=inpatient&ward_id=ward-1',
    );
  });

  it('routes emergency walk-in intake to Find or Register with emergency intent', () => {
    actor.adminAccess.capabilities.push('nursing.task.manage');
    actor.accessContext.features = ['appointments', 'wards', 'admissions', 'emergency'];
    renderCareArea(<EmergencyCareAreaPage />);

    expect(screen.getByText('Add Walk-In')).toBeInTheDocument();
    expect(screen.queryByText('Emergency Encounters')).toBeNull();
    expect(screen.getByRole('link', { name: /Start/i })).toHaveAttribute(
      'href',
      '/patients/find-or-register?intent=emergency',
    );
  });

  it('offers the emergency list only with encounter read access', () => {
    actor.adminAccess.capabilities.push('nursing.task.manage', 'encounter.view');
    actor.accessContext.features.push('emergency', 'encounters');
    renderCareArea(<EmergencyCareAreaPage />);
    expect(screen.getByRole('link', { name: 'Open list Emergency Encounters' })).toHaveAttribute('href', '/encounters?tab=emergency');
  });

  it('does not offer emergency walk-in intake to staff with only inpatient nursing access', () => {
    actor.adminAccess.capabilities.push('nursing.task.manage');
    actor.accessContext.features = ['nursing'];
    renderCareArea(<EmergencyCareAreaPage />);
    expect(screen.queryByText('Add Walk-In')).toBeNull();
  });
});
