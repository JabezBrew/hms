import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import EncounterWorkspace from './EncounterWorkspace';

const encounterQuery = vi.fn();
const patientQuery = vi.fn();
vi.mock('@/features/encounters/hooks/useEncounterQueries', () => ({ useEncounter: (id) => encounterQuery(id) }));
vi.mock('@/features/patients/hooks/usePatientQueries', () => ({ usePatient: (id) => patientQuery(id) }));
vi.mock('@/shared/hooks/usePageMeta', () => ({ usePageMeta: () => null }));

const encounter = {
  id: '00000000-0000-4000-8000-000000000001',
  patient_id: '00000000-0000-4000-8000-000000000002',
  patient_name: 'Demo Name',
  patient_mrn: 'TEST-1',
  status: 'in-progress',
  encounter_type: 'outpatient',
};

function WorkspaceRoute() {
  return (
    <MemoryRouter initialEntries={[`/encounters/${encounter.id}/workspace`]}>
      <Routes>
        <Route path="/encounters/:id/workspace" element={<EncounterWorkspace />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('EncounterWorkspace', () => {
  beforeEach(() => {
    encounterQuery.mockReturnValue({ data: encounter });
    patientQuery.mockReturnValue({ data: { id: encounter.patient_id, date_of_birth: '1985-01-01' } });
  });

  it('uses confirmed patient context and links to the corresponding Chronicle without sample chart data', () => {
    render(<WorkspaceRoute />);
    expect(screen.getByRole('heading', { name: 'Demo Name' })).toBeVisible();
    expect(screen.getByText('MRN TEST-1')).toBeVisible();
    expect(screen.getByText('DOB 1985-01-01')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Patient Chronicle' })).toHaveAttribute(
      'href', `/patients/${encounter.patient_id}/chronicle?visit=${encounter.id}`,
    );
    expect(screen.queryByText(/DNR|Penicillin|Hypertension|Metformin|Fall Risk/i)).toBeNull();
    expect(screen.getByText(/temporary drafts/i)).toBeVisible();
  });

  it('does not pair a patient with another patient’s date of birth', () => {
    patientQuery.mockReturnValue({ data: { id: 'unrelated', date_of_birth: '1985-01-01' } });
    render(<WorkspaceRoute />);
    expect(screen.queryByText(/1985-01-01/)).toBeNull();
  });

  it('does not display a stale encounter after access fails', () => {
    encounterQuery.mockReturnValue({ data: encounter, isError: true });
    render(<WorkspaceRoute />);
    expect(screen.getByText('Encounter unavailable')).toBeVisible();
    expect(screen.queryByText('Demo Name')).toBeNull();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(patientQuery).toHaveBeenLastCalledWith(null);
  });

  it('retains draft work on tab switches and resets it when the patient changes', async () => {
    const user = userEvent.setup();
    const view = render(<WorkspaceRoute />);
    fireEvent.change(screen.getByLabelText('Note draft'), { target: { value: 'Draft text' } });
    await user.click(screen.getByRole('tab', { name: 'Review of Systems' }));
    await user.click(screen.getByRole('button', { name: 'Eyes abnormal' }));
    await user.click(screen.getByRole('tab', { name: 'Orders & Plan' }));
    fireEvent.change(screen.getByLabelText('Medication'), { target: { value: 'Test' } });
    fireEvent.change(screen.getByLabelText('Dose'), { target: { value: 'Test dose' } });
    await user.click(screen.getByRole('button', { name: 'Add to draft' }));
    expect(screen.getByRole('button', { name: 'Remove Test Test dose' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /send/i })).toBeNull();
    await user.click(screen.getByRole('tab', { name: 'Review of Systems' }));
    expect(screen.getByRole('button', { name: 'Eyes abnormal' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('tab', { name: 'Clinical Note' }));
    expect(screen.getByLabelText('Note draft')).toHaveValue('Draft text');
    encounterQuery.mockReturnValue({ data: { ...encounter, patient_id: 'different' } });
    view.rerender(<WorkspaceRoute />);
    expect(screen.getByLabelText('Note draft')).toHaveValue('');
    expect(screen.queryByRole('link', { name: 'Patient Chronicle' })).toBeNull();
  });
});
