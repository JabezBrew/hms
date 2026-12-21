import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MyWorkPage from './MyWorkPage';
import ProviderDashboard from './ProviderDashboard';

const runtime = window.__HMS_RUNTIME_CONFIG__;
const actor = {
  role: 'nurse',
  adminAccess: { capabilities: ['ward.view', 'appointment.view', 'patient.demographics.view'] },
  accessContext: { features: ['wards', 'appointments', 'patients'], patient_visibility: ['demographics'] },
};
const probe = vi.hoisted(() => ({ clinic: vi.fn(), work: vi.fn(), canUse: vi.fn() }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: actor, facilityCode: 'TEST' }) }));
vi.mock('@/features/dashboards/hooks', () => ({
  useDashboardModuleGates: () => ({
    hasFeatureMap: true,
    appointmentsEnabled: true,
    isResolving: false,
    canUse: probe.canUse,
  }),
}));
vi.mock('@/features/care-areas/hooks/useCareAreaQueries', () => ({
  useCareAreaMyWork: probe.work,
  useSingleClinic: probe.clinic,
}));
vi.mock('@/shared/hooks/usePageMeta', () => ({ usePageMeta: () => null }));

describe('My Work access', () => {
  beforeEach(() => {
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
    probe.clinic.mockReturnValue(null);
    probe.work.mockReturnValue({ data: {} });
    probe.canUse.mockReturnValue(true);
  });
  afterEach(() => {
    window.__HMS_RUNTIME_CONFIG__ = runtime;
    vi.clearAllMocks();
  });
  it('uses the assigned work preview and permitted schedule actions on the provider dashboard', () => {
    probe.work.mockReturnValue({ data: { inpatient: { assigned_wards: [{ ward_id: 'w1', ward_name: 'Synthetic Ward' }] } } });
    render(<MemoryRouter><ProviderDashboard /></MemoryRouter>);
    expect(screen.getByText('Synthetic Ward')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Schedule' })).toHaveAttribute('href', '/appointments');
    expect(screen.queryByText('New Appointment')).not.toBeInTheDocument();
    expect(screen.queryByText(/tasks pending/)).not.toBeInTheDocument();
  });
  it('lets registration-only facilities reach Patient Directory without Chronicle', () => {
    probe.canUse.mockImplementation((features) => features.every((feature) => feature === 'patient_registration'));
    render(<MemoryRouter><MyWorkPage /></MemoryRouter>);
    expect(screen.getByRole('link', { name: 'Open Patient Directory' })).toHaveAttribute('href', '/patients');
    expect(screen.queryByRole('link', { name: 'Open My context' })).not.toBeInTheDocument();
    expect(probe.clinic).toHaveBeenCalledWith(false);
    expect(probe.work).toHaveBeenCalledWith({ enabled: false });
  });
  it('opens the sole clinic and assigned ward directly and keeps intake reachable', () => {
    probe.clinic.mockReturnValue('clinic-1');
    probe.work.mockReturnValue({ data: { inpatient: { assigned_wards: [{ ward_id: 'ward-1', ward_name: 'Ward' }] } } });
    render(<MemoryRouter><MyWorkPage /></MemoryRouter>);
    expect(screen.getByRole('link', { name: 'Open Waiting room' })).toHaveAttribute('href', '/clinics/clinic-1/waiting-room');
    expect(screen.getByRole('link', { name: 'Open Ward Board' })).toHaveAttribute('href', '/wards/ward-1/board');
    expect(screen.getByRole('link', { name: 'All inpatient actions' })).toHaveAttribute('href', '/care-areas/inpatient');
    expect(screen.getByRole('link', { name: 'All outpatient actions' })).toHaveAttribute('href', '/care-areas/outpatient');
    expect(screen.queryByText('Emergency')).toBeNull();
  });
  it('retains work area choices when several wards are assigned or no sole clinic was confirmed', () => {
    probe.work.mockReturnValue({ data: { inpatient: { assigned_wards: [{ ward_id: 'w1' }, { ward_id: 'w2' }] } } });
    render(<MemoryRouter><MyWorkPage /></MemoryRouter>);
    expect(screen.getByRole('link', { name: 'Open Outpatient' })).toHaveAttribute('href', '/care-areas/outpatient');
    expect(screen.getByRole('link', { name: 'Open Inpatient' })).toHaveAttribute('href', '/care-areas/inpatient');
  });
  it('keeps full destination names and accessible actions in compact work cards', () => {
    render(<MemoryRouter><MyWorkPage /></MemoryRouter>);
    for (const title of ['Outpatient', 'Inpatient', 'Patient Directory']) {
      const label = screen.getByText(title);
      expect(label).not.toHaveClass('truncate');
      expect(screen.getByRole('link', { name: `Open ${title}` })).toHaveAccessibleName(`Open ${title}`);
    }
  });
});
