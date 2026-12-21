import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import {
  MyWorkPreviewList,
} from './CareAreaWorkTables';

function renderWithRouter(ui) {
  return render(<MemoryRouter>{ui}</MemoryRouter>);
}

describe('care area work tables', () => {
  it('links outpatient rows to Chronicle with a real encounter scope when available', () => {
    renderWithRouter(
      <MyWorkPreviewList
        items={[
          {
            id: 'visit-1',
            visit_id: 'visit-1',
            encounter_id: 'encounter-1',
            patient_id: 'patient-1',
            patient_name: 'Patient One',
            patient_mrn: 'MRN-1',
            visit_status: 'called',
            checked_in_at: '2026-06-06T09:00:00Z',
          },
          {
            id: 'visit-2',
            visit_id: 'visit-2',
            encounter_id: null,
            patient_id: 'patient-2',
            patient_name: 'Patient Two',
            patient_mrn: 'MRN-2',
            visit_status: 'waiting',
            checked_in_at: '2026-06-06T09:15:00Z',
          },
        ]}
      />,
    );

    const chronicleLinks = screen.getAllByRole('link', { name: /Patient/ });
    expect(chronicleLinks[0]).toHaveAttribute('href', '/patients/patient-1?visit=encounter-1');
    expect(chronicleLinks[1]).toHaveAttribute('href', '/patients/patient-2');
  });

  it('retains explicit triage context without inferring a visit from the queue ID', () => {
    renderWithRouter(
      <MyWorkPreviewList items={[
        { id: 'triage-1', patient_id: 'patient-1', visit_encounter_id: 'encounter-1', patient_name: 'Assigned' },
        { id: 'triage-2', patient_id: 'patient-2', patient_name: 'Waiting' },
      ]} />,
    );
    expect(screen.getByRole('link', { name: 'Assigned' })).toHaveAttribute('href', '/patients/patient-1?visit=encounter-1');
    expect(screen.getByRole('link', { name: 'Waiting' })).toHaveAttribute('href', '/patients/patient-2');
  });
});
