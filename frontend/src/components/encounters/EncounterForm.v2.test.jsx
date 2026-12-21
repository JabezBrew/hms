import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EncounterForm } from './EncounterForm';

const createEncounter = vi.fn();
const updateEncounter = vi.fn();
const setPatientSearchTerm = vi.fn();
const setPractitionerSearchTerm = vi.fn();
const actor = {
  adminAccess: { capabilities: ['patient.demographics.view', 'encounter.manage'] },
  accessContext: { patient_visibility: ['demographics'], features: [] },
};
let emergencyEncountersEnabled, encounter;

vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: actor }) }));
vi.mock('@/features/dashboards/hooks/useDashboardModuleGates', () => ({
  useDashboardModuleGates: () => ({ emergencyEncountersEnabled }),
}));

vi.mock('@/components/appointments/DoctorAvailabilityCalendar', () => ({
  default: () => <div data-testid="legacy-availability-calendar" />,
}));

vi.mock('@/features/encounters/hooks/useEncounterQueries', () => ({
  useCreateEncounter: () => ({ mutate: createEncounter }),
  useUpdateEncounter: () => ({ mutate: updateEncounter }),
  useEncounter: () => ({
    data: encounter,
    isLoading: false,
    isError: false,
    error: null,
  }),
  useSearchPatientsForEncounter: () => ({
    data: [
      { id: 'patient-1', name: 'Ama Mensah', mrn: 'TEST-A', date_of_birth: '1990-03-09' },
      { id: 'patient-2', name: 'Ama Mensah', mrn: 'TEST-B', date_of_birth: '1997-01-01' },
    ],
    isLoading: false,
    searchTerm: '',
    setSearchTerm: setPatientSearchTerm,
  }),
  useSearchPractitioners: () => ({
    data: [{ id: 'practitioner-1', name: 'Dr. Mensah' }],
    isLoading: false,
    searchTerm: '',
    setSearchTerm: setPractitionerSearchTerm,
  }),
}));

function renderCreateForm() {
  return render(
    <MemoryRouter initialEntries={['/encounters/new']}>
      <Routes>
        <Route path="/encounters/new" element={<EncounterForm />} />
        <Route path="/encounters/:id" element={<div>Encounter detail route</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('EncounterForm Rust V2 bridge', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    actor.accessContext.features = ['encounters', 'emergency'];
    emergencyEncountersEnabled = true;
    encounter = null;
    window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  });

  afterEach(() => {
    delete window.__HMS_RUNTIME_CONFIG__;
  });

  it.each([
    [false, ['encounters', 'emergency'], false],
    [true, ['encounters', 'nursing'], false],
    [true, ['encounters', 'emergency'], true],
  ])('offers emergency and triage with service %s and staff access %j', async (enabled, features, allowed) => {
    emergencyEncountersEnabled = enabled;
    actor.accessContext.features = features;
    const user = userEvent.setup();
    renderCreateForm();
    screen.getByRole('combobox').focus();
    await user.keyboard('{ArrowDown}');
    expect(await screen.findByRole('option', { name: 'Outpatient' })).toBeVisible();
    expect(Boolean(screen.queryByRole('option', { name: 'Emergency' }))).toBe(allowed);
    expect(Boolean(screen.queryByRole('option', { name: 'Triage' }))).toBe(allowed);
  });

  it('identifies the fixed patient and preserves their ID when editing', async () => {
    encounter = {
      patient_id: 'patient-1', patient_name: 'Demo Name', patient_mrn: 'TEST-1',
      encounter_type: 'outpatient', status: 'in-progress',
    };
    render(<MemoryRouter><EncounterForm isEditing /></MemoryRouter>);
    expect(screen.getByText('Demo Name')).toBeVisible();
    expect(screen.getByText('MRN TEST-1')).toBeVisible();
    expect(screen.queryByPlaceholderText('Search for a patient...')).toBeNull();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Update Encounter' }));
    expect(updateEncounter).toHaveBeenCalledWith(
      expect.objectContaining({ data: { patient_id: 'patient-1', encounter_type: 'outpatient' } }),
      expect.any(Object),
    );
  });

  it('never reclassifies an existing emergency encounter as outpatient after shutdown', () => {
    emergencyEncountersEnabled = false;
    encounter = { patient_id: 'patient-1', encounter_type: 'emergency', status: 'in-progress' };
    render(<MemoryRouter><EncounterForm isEditing /></MemoryRouter>);
    expect(screen.getByText(/unavailable for editing/)).toBeVisible();
    expect(screen.queryByText('Outpatient')).toBeNull();
    expect(updateEncounter).not.toHaveBeenCalled();
  });

  it('keeps an existing admission read-only on direct edit navigation', () => {
    encounter = { patient_id: 'patient-1', encounter_type: 'inpatient', status: 'in-progress' };
    render(
      <MemoryRouter initialEntries={['/encounters/example/edit']}>
        <Routes>
          <Route path="/encounters/:id/edit" element={<EncounterForm isEditing />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText(/manage inpatient care through the admission/i)).toBeVisible();
    expect(screen.getByRole('link', { name: 'View encounter' })).toHaveAttribute('href', '/encounters/example');
    expect(screen.queryByRole('button', { name: /update encounter/i })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(updateEncounter).not.toHaveBeenCalled();
  });

  it('submits the generated Rust V2 encounter contract without requiring legacy-only form fields', async () => {
    const user = userEvent.setup();
    createEncounter.mockImplementation((_payload, options) => {
      options?.onSuccess?.({ id: 'encounter-1' });
    });

    renderCreateForm();

    expect(screen.queryByText('Practitioner')).not.toBeInTheDocument();
    expect(screen.queryByText('Reason for Visit')).not.toBeInTheDocument();
    expect(screen.queryByText('Service Type')).not.toBeInTheDocument();
    expect(screen.queryByText('Location')).not.toBeInTheDocument();
    expect(screen.queryByTestId('legacy-availability-calendar')).not.toBeInTheDocument();

    await user.type(screen.getByPlaceholderText('Search for a patient...'), 'Ama');
    expect(await screen.findByText('MRN TEST-B · DOB 1997-01-01')).toBeVisible();
    await user.click(screen.getByText('MRN TEST-A · DOB 1990-03-09'));
    expect(screen.getByText('MRN TEST-A · DOB 1990-03-09')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Create Encounter' }));

    await waitFor(() => {
      expect(createEncounter).toHaveBeenCalledWith(
        expect.objectContaining({
          patient_id: 'patient-1',
          encounter_type: 'outpatient',
        }),
        expect.any(Object),
      );
    });
  });
});
