// Component/query wiring controls with explicitly mocked access/provenance.
// Actual generated transport controls live in api.test.js; native access and
// browser focus/clock evidence remain coordinator-owned and unrun here.
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NotePatientContext } from '@/features/clinical-notes/NotePatientContext';
import { ChronicleClinicalPermissionsContext } from '../../../clinicalPermissions';
import TimelineEntry from '@/components/chronicle/TimelineEntry';
import NoteDetailModal from '@/components/chronicle/NoteDetailModal';
import WardRoundHistoryDialog from '../WardRoundHistoryDialog';
import { wardRoundHistory } from '../model';
import { entry, historicalRound, narrative, patient, patientId, roundId, ids, selectedAdmissionId } from './fixtures';

const seams = vi.hoisted(() => ({ read: vi.fn(), access: { canRead: true, scope: 'synthetic-A' }, current: new WeakSet(), leaseCurrent: true }));
vi.mock('../api', () => ({ readWardRoundHistory: (...args) => seams.read(...args), isHistoryObservationCurrent: value => Boolean(value && seams.current.has(value)) }));
vi.mock('../useHistoryAccess', () => ({ useHistoryAccess: () => seams.access }));
vi.mock('@/shared/hooks/useScopedNotifications', () => ({ useScopedNotifications: () => () => ({ isCurrent: () => seams.leaseCurrent }) }));
vi.mock('@/features/clinical-notes/components/ClinicalNoteDialog', () => ({ default: () => <p>Existing clinical note protocol</p> }));
const runtime = window.__HMS_RUNTIME_CONFIG__;
let client;
function detail(changes) {
  const value = wardRoundHistory(historicalRound(changes), { patientId, roundId }); seams.current.add(value); return value;
}
function tree(child, context = patient, full = true) {
  return <QueryClientProvider client={client}><ChronicleClinicalPermissionsContext.Provider value={{ can_view_full_clinical: full, can_add_note: false }}><NotePatientContext.Provider value={context}>{child}</NotePatientContext.Provider></ChronicleClinicalPermissionsContext.Provider></QueryClientProvider>;
}
const dialog = (open = true, selected = entry, onOpenChange = vi.fn()) => <WardRoundHistoryDialog {...{ open, onOpenChange }} entry={selected} />;
beforeEach(() => {
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  seams.access = { canRead: true, scope: 'synthetic-A' }; seams.current = new WeakSet(); seams.leaseCurrent = true;
  seams.read.mockResolvedValue(detail());
});
afterEach(() => { cleanup(); client.clear(); window.__HMS_RUNTIME_CONFIG__ = runtime; });

it('opens a persisted completed Ward entry through the actual timeline/detail seam with selected admission B unchanged', async () => {
  render(tree(<><textarea aria-label="Current admission draft" defaultValue="Synthetic unchanged B draft" /><TimelineEntry entry={entry} /></>));
  expect(patient.admissionId).toBe(selectedAdmissionId);
  fireEvent.click(screen.getByRole('button', { name: 'View details' }));
  expect(await screen.findByText(narrative)).toBeInTheDocument();
  expect(seams.read).toHaveBeenCalledWith(patientId, roundId, { signal: expect.any(AbortSignal) });
  expect(screen.getByRole('textbox', { name: 'Current admission draft', hidden: true })).toHaveValue('Synthetic unchanged B draft');
  expect(screen.getByText('Completed · Read only')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /save|verify|commit|complete/i })).not.toBeInTheDocument();
});
it('does not mount historical detail from the summary-only timeline', () => {
  render(tree(<TimelineEntry entry={entry} />, patient, false));
  expect(screen.queryByRole('button', { name: 'View details' })).not.toBeInTheDocument(); expect(seams.read).not.toHaveBeenCalled();
});
it('retains the keyboard context on read revocation and returns focus to the timeline action on Escape', async () => {
  const keyboard = userEvent.setup();
  const timeline = () => tree(<TimelineEntry entry={entry} />);
  const view = render(timeline());
  const opener = screen.getByRole('button', { name: 'View details' });
  opener.focus();
  await keyboard.keyboard('{Enter}');
  await screen.findByText(narrative);
  const modal = screen.getByRole('dialog');
  const close = screen.getByRole('button', { name: 'Close record' });
  close.focus();

  seams.access = { canRead: false, scope: 'synthetic-denied' };
  view.rerender(timeline());
  expect(screen.getByRole('dialog')).toBe(modal);
  expect(screen.getByText('Round access unavailable')).toBeInTheDocument();
  expect(screen.queryByText(narrative)).not.toBeInTheDocument();
  expect(close).toHaveFocus();

  await keyboard.keyboard('{Escape}');
  await waitFor(() => expect(opener).toHaveFocus());
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});
it('preserves the existing clinical-note delegation and legacy Ward detail behavior', async () => {
  const view = render(tree(<NoteDetailModal open entry={{ ...entry, type: 'doctor_note', entry_type: 'note' }} onOpenChange={vi.fn()} />));
  expect(await screen.findByText('Existing clinical note protocol')).toBeInTheDocument(); expect(seams.read).not.toHaveBeenCalled();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'django' }; view.rerender(tree(<NoteDetailModal open entry={entry} onOpenChange={vi.fn()} />));
  expect(seams.read).not.toHaveBeenCalled(); expect(screen.queryByText(narrative)).not.toBeInTheDocument();
});
it('requires a new read on close/reopen and conceals previous content while it is pending', async () => {
  const view = render(tree(dialog())); await screen.findByText(narrative);
  view.rerender(tree(dialog(false))); expect(screen.queryByText(narrative)).not.toBeInTheDocument();
  let resolve; seams.read.mockImplementationOnce(() => new Promise(done => { resolve = done; })); view.rerender(tree(dialog()));
  await waitFor(() => expect(seams.read).toHaveBeenCalledTimes(2));
  expect(screen.queryByText(narrative)).not.toBeInTheDocument(); expect(screen.getByRole('status')).toHaveTextContent('Loading protected Ward round');
  resolve(detail({ rendered_note: 'Synthetic freshly reloaded narrative' })); expect(await screen.findByText('Synthetic freshly reloaded narrative')).toBeInTheDocument();
});
it('hides prior clinical content on a real-shaped 403 refetch without synthesizing a saved result', async () => {
  render(tree(dialog())); await screen.findByText(narrative);
  const error = Object.assign(new Error('Synthetic denied read'), { status: 403 }); seams.read.mockRejectedValueOnce(error);
  await act(() => client.invalidateQueries({ queryKey: ['ward-round-history'] }));
  expect(await screen.findByText('Round access denied')).toBeInTheDocument(); expect(screen.queryByText(narrative)).not.toBeInTheDocument();
});
it('unmounts protected content when current access is revoked and rechecks on restoration', async () => {
  const view = render(tree(dialog())); await screen.findByText(narrative);
  seams.access = { canRead: false, scope: 'synthetic-denied' }; view.rerender(tree(dialog()));
  expect(screen.queryByText(narrative)).not.toBeInTheDocument(); expect(screen.getByText('Round access unavailable')).toBeInTheDocument();
  seams.access = { canRead: true, scope: 'synthetic-A' }; seams.read.mockResolvedValueOnce(detail({ rendered_note: 'Synthetic restored fresh read' })); view.rerender(tree(dialog()));
  expect(await screen.findByText('Synthetic restored fresh read')).toBeInTheDocument(); expect(seams.read).toHaveBeenCalledTimes(2);
});
it('cancels a pending old scope and cannot publish its late response after A to B to A', async () => {
  let resolve; seams.read.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const view = render(tree(dialog())); await waitFor(() => expect(seams.read).toHaveBeenCalledTimes(1));
  const oldSignal = seams.read.mock.calls[0][2].signal;
  seams.access = { canRead: false, scope: 'synthetic-B' }; view.rerender(tree(dialog())); expect(oldSignal.aborted).toBe(true);
  seams.access = { canRead: true, scope: 'synthetic-A' }; seams.read.mockResolvedValueOnce(detail({ rendered_note: 'Synthetic current A read' })); view.rerender(tree(dialog()));
  await screen.findByText('Synthetic current A read'); resolve(detail({ rendered_note: 'Synthetic obsolete A read' }));
  await waitFor(() => expect(screen.queryByText('Synthetic obsolete A read')).not.toBeInTheDocument());
  expect(screen.getByText('Synthetic current A read')).toBeInTheDocument();
});
it('rejects an unmatched patient or invalid round before reading and never shows stale metadata as narrative', () => {
  const view = render(tree(dialog(true, { ...entry, patient_id: ids[6] })));
  expect(screen.getByText('Round access unavailable')).toBeInTheDocument(); expect(seams.read).not.toHaveBeenCalled();
  view.rerender(tree(dialog(true, { ...entry, id: 'bad-round', data: { rendered_note: narrative } })));
  expect(seams.read).not.toHaveBeenCalled(); expect(screen.queryByText(narrative)).not.toBeInTheDocument();
});
it('does not show a query response whose actual provenance is no longer current', async () => {
  const value = detail(); seams.current.delete(value); seams.read.mockResolvedValueOnce(value); render(tree(dialog()));
  expect(await screen.findByText('Round unavailable')).toBeInTheDocument(); expect(screen.queryByText(narrative)).not.toBeInTheDocument();
});
it('binds even a current protected observation to the mounted patient and round rather than its query hash', async () => {
  const other = wardRoundHistory(historicalRound({ patient_id: ids[6] }), { patientId: ids[6], roundId });
  seams.current.add(other); seams.read.mockResolvedValueOnce(other); render(tree(dialog()));
  expect(await screen.findByText('Round unavailable')).toBeInTheDocument(); expect(screen.queryByText(narrative)).not.toBeInTheDocument();
});
it('renders narrative as text and labels absent narrative without inventing it from sections', async () => {
  const view = render(tree(dialog())); await screen.findByText(narrative); view.rerender(tree(dialog(false)));
  seams.read.mockResolvedValueOnce(detail({ rendered_note: '<script>Synthetic literal text</script>' })); view.rerender(tree(dialog()));
  expect(await screen.findByText('<script>Synthetic literal text</script>')).toBeInTheDocument(); expect(document.querySelector('script')).toBeNull();
  view.rerender(tree(dialog(false))); seams.read.mockResolvedValueOnce(detail({ rendered_note: null })); view.rerender(tree(dialog()));
  expect(await screen.findByText('No narrative was recorded.')).toBeInTheDocument(); expect(screen.getByText('Synthetic historical assessment')).toBeInTheDocument();
});
it('shows saved output titles from the exact historical detail instead of the timeline preview', async () => {
  const artifact = { resource_type: 'nursing_task', resource_id: ids[7] };
  const title = '<b>Synthetic saved nursing task</b>';
  seams.read.mockResolvedValueOnce(detail({ artifacts: [{ ...artifact, title }] }));
  const preview = { ...entry, data: { ...entry.data, created_artifacts: [{ ...artifact, title: 'Synthetic timeline-only task' }] } };
  render(tree(dialog(true, preview)));

  const item = await screen.findByText(title);
  expect(screen.getByRole('region', { name: 'Action results' })).toContainElement(item);
  expect(item).not.toContainHTML('<b>Synthetic saved nursing task</b>');
  expect(screen.queryByText('Synthetic timeline-only task')).not.toBeInTheDocument();
});
