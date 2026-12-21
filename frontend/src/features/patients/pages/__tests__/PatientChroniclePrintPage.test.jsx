import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import PatientChroniclePrintPage from '../PatientChroniclePrintPage';

const { context, results } = vi.hoisted(() => {
  const measurement = { entry_type: 'weight', value: 64, unit: 'kg', measured_at: '2026-12-17T12:30:00Z' };
  return {
    context: {
      summaries: { vitals: [measurement, { ...measurement, value: 61, measured_at: '2026-12-15T12:30:00Z' }] },
      allergies: [{ id: 'opaque-allergy', patient_id: 'opaque-patient', substance: 'Synthetic allergen', reaction: 'Rash', severity: 'severe', status: 'active' }],
    },
    results: [
      { id: '1', type: 'vitals', entry_type: 'vitals', data: measurement, content: 'weight 64 kg' },
      { id: '2', type: 'vitals', entry_type: 'vitals', data: { pain_level: 0 } },
      { id: '3', type: 'lab_result', data: { results: [{ test_name: 'Test value', value: 0, unit: 'mg' }] } },
    ],
  };
});

vi.mock('@/features/patients/hooks/usePatientQueries', () => ({ usePatient: () => ({ data: { name: 'Test patient' } }) }));
vi.mock('@/features/encounters/hooks/useEncounterQueries', () => ({ usePatientEncounters: () => ({ data: [] }) }));
vi.mock('@/hooks/useChronicleContext', () => ({ useChronicleContext: () => ({ data: context }) }));
vi.mock('@/hooks/useTimelineQueries', () => ({ timelineKeys: { listParams: () => [] } }));
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: { results } }) }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/shared/hooks/usePageMeta', () => ({ usePageMeta: () => null }));
vi.mock('@/components/OfflineIndicator', () => ({ OfflineIndicator: () => null }));

afterEach(() => vi.restoreAllMocks());

it('keeps units, zeroes, and allergy context in the print view without exposing internal identifiers', () => {
  vi.spyOn(window, 'print').mockImplementation(() => {});
  render(<MemoryRouter><PatientChroniclePrintPage /></MemoryRouter>);
  expect(screen.getByText('Synthetic allergen · Severe · Rash · Active')).toBeVisible();
  expect(screen.queryByText(/opaque-/)).not.toBeInTheDocument();
  expect(screen.getByText('Weight 64 kg')).toBeVisible();
  expect(screen.queryByText(/61 kg/)).not.toBeInTheDocument();
  expect(screen.getByText('64 kg')).toBeVisible();
  expect(screen.getByText('Pain 0')).toBeVisible();
  expect(screen.getByText('0 mg')).toBeVisible();
});
