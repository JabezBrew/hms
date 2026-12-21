import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';
import { useWardBoard, useWardBoardContext } from '@/features/ward-board/hooks';
import { createNoteDraftSession, NoteDraftSession } from '@/features/clinical-notes/noteDraftSession';
import ChronicleWardList from '../ChronicleWardList';
import { ChronicleVitalsStrip } from '../ChronicleVitalsStrip';

vi.mock('@/features/ward-board/hooks', () => ({ useWardBoard: vi.fn(), useWardBoardContext: vi.fn() }));
const rows = ['one', 'two'].map(id => ({
  patient_id: id, admission_id: 'stay-' + id, patient_name: 'Synthetic ' + id, ward_id: 'unit',
}));
const context = { data: { assigned_wards: [{ ward_id: 'unit', ward_name: 'Unit A' }] }, isFetchedAfterMount: true };
const board = { isFetchedAfterMount: true, data: { results: rows, next: true } };

function Destination() {
  const { pathname, search, state } = useLocation();
  return <output>{pathname}{search} page {state?.chronicleWardPage}</output>;
}
function mount(props = {}) {
  return render(<MemoryRouter>
    <ChronicleWardList wardId="unit" patientId="one" admissionId="stay-one" onBeforeLeave={() => true} {...props} />
    <Destination />
  </MemoryRouter>);
}
beforeEach(() => {
  vi.clearAllMocks();
  useWardBoardContext.mockReturnValue(context);
  useWardBoard.mockReturnValue(board);
});
it.each([{ data: {} }, { isError: true }, { isFetchedAfterMount: false }])('waits for fresh ward permission before requesting patients', override => {
  useWardBoardContext.mockReturnValue({ ...context, ...override });
  mount();
  expect(useWardBoard).not.toHaveBeenCalled();
  expect(screen.queryByText(/Synthetic/)).not.toBeInTheDocument();
});
it.each([{ isError: true }, { isFetchedAfterMount: false }, { data: { results: [{ ...rows[0], ward_id: 'other' }] } }])('withholds denied, cached and out-of-ward rows', override => {
  useWardBoard.mockReturnValue({ ...board, ...override });
  mount();
  expect(screen.queryByText(/Synthetic/)).not.toBeInTheDocument();
});
it('guards the selection, keeps the page and carries only the chosen admission to the next chart', () => {
  const leave = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
  mount({ onBeforeLeave: leave });
  expect(screen.getByRole('button', { name: /Synthetic one/ })).toHaveAttribute('aria-current', 'page');
  fireEvent.click(screen.getByRole('button', { name: /Synthetic two/ }));
  expect(screen.getByRole('status')).not.toHaveTextContent('wardAdmission');
  fireEvent.click(screen.getByRole('button', { name: 'Next ward page' }));
  expect(useWardBoard).toHaveBeenLastCalledWith({ ward_id: 'unit', page: 2, page_size: 10 }, expect.objectContaining({ placeholderData: undefined }));
  fireEvent.click(screen.getByRole('button', { name: /Synthetic two/ }));
  expect(screen.getByRole('status')).toHaveTextContent('/patients/two/chronicle?wardAdmission=stay-two page 2');
});
it('keeps the queue in reach in the split view and requires the exact admission for Next', () => {
  mount({ compact: true, admissionId: 'old' });
  expect(screen.queryByText('Next patient')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Unit A' }));
  expect(screen.getByRole('button', { name: /Synthetic one/ })).not.toHaveAttribute('aria-current');
});
it('keeps distinct observation times visible beside values from different measurements', () => {
  render(<ChronicleVitalsStrip vitals={[
    { name: 'Pulse', value: 80, unit: 'bpm', timestamp: '2026-01-10T08:30:00Z' },
    { name: 'Temperature', value: 37, unit: '°C' },
  ]} />);
  expect(screen.getByText('Time unavailable')).toBeInTheDocument();
  expect(screen.getByText('bpm')).toBeInTheDocument();
  expect(screen.getByText(/30/)).toBeInTheDocument();
});

it('shows counts for matching ward admissions only and reopens those drafts through the authorized chart', () => {
  const session = createNoteDraftSession();
  const target = { patientId: 'two', encounterId: 'active', admissionId: 'stay-two', wardId: 'unit' };
  session.retain({ ...target, admissionId: 'old' }, 'earlier', { form: { body: 'Other admission' } });
  session.retain({ ...target, wardId: 'other' }, 'outside', { form: { body: 'Other ward' } });
  render(<MemoryRouter>
    <NoteDraftSession.Provider value={session}>
      <ChronicleWardList wardId="unit" patientId="one" admissionId="stay-one" onBeforeLeave={() => true} />
      <Destination />
    </NoteDraftSession.Provider>
  </MemoryRouter>);
  expect(screen.queryByText(/Drafts/)).not.toBeInTheDocument();
  act(() => {
    session.retain(target, 'first', { form: { body: 'First private text' } });
    session.retain(target, 'second', { form: { body: 'Second private text' } });
  });
  expect(screen.getByRole('button', { name: /Synthetic two/ })).toHaveTextContent('Drafts (2)');
  expect(screen.getByRole('button', { name: /Synthetic one/ })).not.toHaveTextContent('Drafts');
  expect(screen.queryByText(/private text/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: /Synthetic two/ }));
  expect(screen.getByRole('status')).toHaveTextContent('/patients/two/chronicle?wardAdmission=stay-two&action=note page 1');
  act(() => session.clearPatient('two'));
  expect(screen.queryByText(/Drafts/)).not.toBeInTheDocument();
});

it('keeps ward rows readable without dropping a live panel by switching patients', () => {
  const leave = vi.fn();
  mount({ compact: true, navigationPaused: true, onBeforeLeave: leave });
  expect(screen.queryByText('Next patient')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Unit A' }));
  expect(screen.getByRole('button', { name: 'Open Ward Board' })).toBeDisabled();
  const other = screen.getByRole('button', { name: /Synthetic two/ });
  expect(other).toBeDisabled();
  fireEvent.click(other);
  expect(leave).not.toHaveBeenCalled();
  expect(screen.getByRole('status')).not.toHaveTextContent('wardAdmission');
});
