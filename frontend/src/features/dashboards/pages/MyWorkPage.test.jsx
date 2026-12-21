import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MyWorkPage from './MyWorkPage';

const actor = {
  id: 'test', role: 'doctor',
  adminAccess: { capabilities: ['ward.view', 'appointment.view', 'patient.demographics.view', 'clinical_documentation.view', 'encounter.manage'] },
  accessContext: { facility_id: 'facility', active_profile: 'hospital', features: ['wards', 'appointments', 'patients', 'admissions', 'nursing', 'encounters'], patient_visibility: ['demographics', 'full_clinical'] },
};
const probe = vi.hoisted(() => ({ work: vi.fn(), canUse: vi.fn(), wards: vi.fn() }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: actor, facilityCode: 'TEST' }) }));
vi.mock('@/features/dashboards/hooks', () => ({
  useDashboardModuleGates: () => ({
    hasFeatureMap: true,
    appointmentsEnabled: true,
    rostersEnabled: true,
    isResolving: false,
    canUse: probe.canUse,
  }),
}));
vi.mock('@/features/care-areas/hooks/useCareAreaQueries', () => ({ useCareAreaMyWork: probe.work }));
vi.mock('@/features/care-areas/components/OutpatientQueue', () => ({ default: () => <h2>Clinic queue</h2> }));
vi.mock('@/features/wards/hooks/useWardQueries', () => ({ useWards: probe.wards }));
vi.mock('@/features/triage/pages/TriagePage', () => ({ TriageQueuePanel: () => <h2>Triage queue</h2> }));
vi.mock('@/shared/hooks/usePageMeta', () => ({ usePageMeta: () => null }));
vi.mock('@/features/patients/hooks/useChronicleIntent', () => ({ useChronicleIntent: () => ({}) }));
vi.mock('@/shared/hooks/useIntentPrefetch', () => ({ useIntentPrefetch: () => ({}) }));

function LocationProbe() {
  return <output>{useLocation().search}</output>;
}

function mount(path = '/my-work') {
  render(<MemoryRouter initialEntries={[path]}><MyWorkPage /><LocationProbe /></MemoryRouter>);
}

describe('My Work clinical lanes', () => {
  beforeEach(() => {
    vi.stubGlobal('__HMS_RUNTIME_CONFIG__', { apiMode: 'rust-v2' });
    probe.work.mockReturnValue({ data: {
      inpatient: { assigned_wards: [{ ward_id: 'w1', ward_name: 'Synthetic Ward' }] },
      outpatient: { active_visits: [{ patient_id: 'p1', encounter_id: 'enc', patient_display_name: 'Active visit' }] },
    } });
    probe.wards.mockReturnValue({ data: { results: [{ id: 'w1', name: 'Synthetic Ward' }] } });
    probe.canUse.mockReturnValue(true);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    actor.adminAccess.capabilities = actor.adminAccess.capabilities.slice(0, 5);
    actor.accessContext.features = actor.accessContext.features.slice(0, 6);
  });

  it('keeps the live clinic and visit context in view and mounts inpatient work only after selection', async () => {
    mount();
    expect(await screen.findByText('Clinic queue')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Active visit' })).toHaveAttribute('href', '/patients/p1?visit=enc');
    expect(screen.getByRole('link', { name: 'Schedule' })).toHaveAttribute('href', '/appointments');
    expect(screen.queryByRole('link', { name: /New appointment/i })).toBeNull();
    expect(probe.wards).not.toHaveBeenCalled();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Inpatient' }), { button: 0 });
    expect(await screen.findByRole('link', { name: 'Synthetic Ward' })).toHaveAttribute('href', '/wards/w1/board');
    expect(screen.getByText('?tab=inpatient')).toBeVisible();
    expect(screen.queryByText('Clinic queue')).toBeNull();
    expect(screen.queryByRole('link', { name: /Find or register/ })).toBeNull();
    expect(probe.wards).toHaveBeenCalledWith({ is_active: true }, { enabled: false });
  });

  it('keeps intake beside assigned wards for authorized admissions', async () => {
    actor.adminAccess.capabilities.push('admission.manage', 'patient.create');
    mount('/my-work?tab=inpatient');
    expect(await screen.findByRole('link', { name: 'Find or register Synthetic Ward' })).toHaveAttribute('href', '/patients/find-or-register?intent=inpatient&ward_id=w1');
    expect(screen.getByRole('link', { name: 'Admission requests' })).toHaveAttribute('href', '/admissions/requests');
  });

  it('shows the actionable emergency queue only when granted', async () => {
    actor.adminAccess.capabilities.push('nursing.task.manage');
    actor.accessContext.features.push('emergency');
    mount('/my-work?tab=emergency');
    expect(await screen.findByText('Triage queue')).toBeVisible();
    expect(screen.queryByText('Clinic queue')).toBeNull();
  });

  it('ignores unauthorized tab overrides', async () => {
    mount('/my-work?tab=emergency');
    expect(await screen.findByText('Clinic queue')).toBeVisible();
    expect(screen.queryByRole('tab', { name: 'Emergency' })).toBeNull();
    expect(screen.queryByText('Triage queue')).toBeNull();
  });

  it.each([true, false])('requires an explicit roster grant when the service is enabled (%s)', (granted) => {
    actor.accessContext.features.push('department_rosters');
    if (granted) actor.adminAccess.capabilities.push('roster.view');
    probe.canUse.mockImplementation(features => features.includes('patient_chronicle'));
    mount();
    const roster = screen.queryByRole('link', { name: 'Duty Roster' });
    if (granted) expect(roster).toHaveAttribute('href', '/admin/organization/duty-roster');
    else expect(roster).toBeNull();
  });

  it('retains a context-only landing for patients without a care-area module', () => {
    probe.canUse.mockImplementation(features => features.length === 1 && features[0] === 'patient_chronicle');
    probe.work.mockReturnValue({ data: { patient_context: { recent_patients: [{ id: 'p2', display_name: 'Recent' }] } } });
    mount();
    expect(screen.getByRole('link', { name: 'My Patients' })).toHaveAttribute('href', '/patients?tab=mine');
    expect(screen.getByRole('link', { name: 'Recent' })).toHaveAttribute('href', '/patients/p2');
    expect(screen.queryByRole('tab')).toBeNull();
  });

  it('lets registration-only facilities reach Patient Directory without preview reads', () => {
    probe.canUse.mockImplementation(features => features.every(feature => feature === 'patient_registration'));
    mount();
    expect(screen.getByRole('link', { name: 'Open Patient Directory' })).toHaveAttribute('href', '/patients');
    expect(probe.work).toHaveBeenCalledWith({ enabled: false });
    expect(screen.queryByRole('tab')).toBeNull();
  });
});
