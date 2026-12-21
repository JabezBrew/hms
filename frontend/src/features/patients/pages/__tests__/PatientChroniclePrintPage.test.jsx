import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { PageMetaProvider } from '@/shared/hooks/usePageMeta';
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
      { id: '1', encounter_id: 'older', type: 'vitals', entry_type: 'vitals', data: measurement, content: 'weight 64 kg' },
      { id: '2', encounter: { id: 'selected' }, type: 'vitals', entry_type: 'vitals', data: { pain_level: 0 } },
      { id: '3', type: 'lab_result', data: { results: [{ test_name: 'Test value', value: 0, unit: 'mg' }] } },
    ],
  };
});

vi.mock('@/features/patients/hooks/usePatientQueries', () => ({ usePatient: () => ({ data: { name: 'Test patient' } }) }));
vi.mock('@/features/encounters/hooks/useEncounterQueries', () => ({
  usePatientEncounters: () => ({ data: [{ id: 'selected' }, { id: 'older' }] }),
}));
vi.mock('@/hooks/useChronicleContext', () => ({ useChronicleContext: () => ({ data: context }) }));
vi.mock('@/hooks/useTimelineQueries', () => ({ timelineKeys: { listParams: () => [] } }));
vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: { results } }) }));
vi.mock('@/lib/auth', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('@/components/OfflineIndicator', () => ({ OfflineIndicator: () => null }));

afterEach(() => vi.restoreAllMocks());

it('keeps units, zeroes, and allergy context in the print view without exposing internal identifiers', async () => {
  vi.spyOn(window, 'print').mockImplementation(() => {});
  render(<MemoryRouter initialEntries={['?visit=all']}><PageMetaProvider><PatientChroniclePrintPage /></PageMetaProvider></MemoryRouter>);
  await waitFor(() => expect(document.title).toBe('Print Chronicle | Ossal'));
  expect(screen.getByText('Synthetic allergen · Severe · Rash · Active')).toBeVisible();
  expect(screen.queryByText(/opaque-/)).not.toBeInTheDocument();
  expect(screen.getByText('Weight 64 kg')).toBeVisible();
  expect(screen.queryByText(/61 kg/)).not.toBeInTheDocument();
  expect(screen.getByText('64 kg')).toBeVisible();
  expect(screen.getByText('Pain 0')).toBeVisible();
  expect(screen.getByText('0 mg')).toBeVisible();
});

it('separates the current summary from the selected timeline and omits unrelated and unlinked rows', () => {
  vi.spyOn(window, 'print').mockImplementation(() => {});
  render(<MemoryRouter initialEntries={['?visit=selected']}><PageMetaProvider><PatientChroniclePrintPage /></PageMetaProvider></MemoryRouter>);
  expect(screen.getByText('Current patient summary across visits')).toBeVisible();
  expect(screen.getByText('Weight 64 kg')).toBeVisible();
  expect(screen.getByText('1 entry')).toBeVisible();
  expect(screen.getByText('Pain 0')).toBeVisible();
  expect(screen.queryByText('64 kg')).not.toBeInTheDocument();
  expect(screen.queryByText('0 mg')).not.toBeInTheDocument();
});

it('refuses an unavailable visit instead of printing a different timeline', () => {
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  render(<MemoryRouter initialEntries={['?visit=removed']}><PageMetaProvider><PatientChroniclePrintPage /></PageMetaProvider></MemoryRouter>);
  expect(screen.getByRole('alert')).toHaveTextContent('Unable to verify the visit');
  expect(screen.queryByText('Pain 0')).not.toBeInTheDocument();
  expect(print).not.toHaveBeenCalled();
});

it.each(['?search=synthetic', '?type=synthetic'])('discards unsafe filters before preparing a printout (%#)', async (search) => {
  const print = vi.spyOn(window, 'print').mockImplementation(() => {});
  function CurrentFilter() {
    return <output>{useLocation().search}</output>;
  }
  render(<MemoryRouter initialEntries={[search]}><PatientChroniclePrintPage /><CurrentFilter /></MemoryRouter>);
  expect(await screen.findByRole('alert')).toHaveTextContent('This print filter is unavailable');
  expect(screen.getByRole('status')).toHaveTextContent('?filter=unsupported');
  expect(screen.queryByText('Weight 64 kg')).not.toBeInTheDocument();
  expect(print).not.toHaveBeenCalled();
});
