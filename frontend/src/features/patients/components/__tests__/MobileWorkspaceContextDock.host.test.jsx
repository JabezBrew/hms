// Host integration contracts. Actual routing/actions/Host, both real parent
// panels and the real Radix portal/focus/layer/hideOthers stack are retained.
// Only domain authority/data/controllers/panes and sidebar chrome are modeled;
// these cases establish no live permission, clock, API or clinical evidence.
import { useState } from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ChronicleWorkspaceHost from '../ChronicleWorkspaceHost';
import { useChronicleWorkspaceRouting } from '@/features/patients/chronicle/useChronicleWorkspaceRouting';
import { useChronicleWorkspaceActions } from '@/features/patients/chronicle/useChronicleWorkspaceActions';

const f = vi.hoisted(() => ({ canRead: true, busy: false, sidebar: vi.fn(), mutate: vi.fn(), reset: vi.fn(), refetch: vi.fn(),
  query: { isFetchedAfterMount: false, isError: false, isFetching: false, data: null, error: null, refetch: vi.fn() } }));
vi.mock('@/components/ui/sidebar', () => ({ useSidebar: () => ({ open: true, setOpen: f.sidebar }) }));
vi.mock('@/features/admissions/moves/hooks/useMoveAccess', () => ({ useMoveAccess: () => ({ canRead: f.canRead, canWrite: true, scope: 'modeled-move-owner' }) }));
vi.mock('@/features/admissions/moves/hooks/queries', () => ({ usePlacement: () => f.query }));
vi.mock('@/features/admissions/moves/hooks/useMoveCommand', () => ({ useMoveCommand: () => ({ busy: f.busy, unknown: false, saved: null, error: null, run: f.mutate, reset: f.reset }) }));
vi.mock('@/features/admissions/moves/components/CurrentMoveView', () => ({ CurrentMoveView: () => <button type="button">Modeled move field</button> }));
vi.mock('@/features/nursing/treatment/useTreatmentAccess', () => ({ useTreatmentAccess: () => ({ canRead: f.canRead, canWrite: true, scope: 'modeled-course-owner' }) }));
vi.mock('@/features/nursing/treatment/hooks', () => ({ useTreatmentContext: () => f.query, useTreatmentCourses: () => f.query, useTreatmentDetail: () => f.query }));
vi.mock('@/features/nursing/treatment/useTreatmentCommand', () => ({ useTreatmentCommand: () => ({ busy: f.busy, locked: f.busy, unknown: false, saved: null, run: f.mutate, reset: f.reset }) }));
vi.mock('@/features/nursing/treatment/useCourseActionReview', () => ({ useCourseActionReview: () => ({ reviewing: false, error: null, start: f.mutate }) }));
vi.mock('@/features/nursing/treatment/CourseWorkspacePanes', () => ({ CourseWorkspaceBrowser: () => <button type="button">Modeled course field</button>, CourseWorkspaceDetails: () => null }));

const runtime = window.__HMS_RUNTIME_CONFIG__;
const patientId = '77111111-0000-4000-8000-000000000001', caseId = '77111111-0000-4000-8000-000000000002';
const person = Object.freeze({ id: patientId, name: 'Synthetic selected patient' });
const mobileContext = Object.freeze({ patientName: 'Synthetic selected patient', visitLabel: 'Explicit selected admission', entryCount: 1, recentNotes: [], latestVitals: [], medications: [], labs: [] });
const cases = [
  { workspace: 'admissionMove', title: 'Move admission bed', field: 'Modeled move field', close: 'Close move', unavailable: 'Admission placement unavailable' },
  { workspace: 'medicationCourses', title: 'Admission medication courses', field: 'Modeled course field', contextTitle: 'Medication courses', close: 'Close medication courses', unavailable: 'Medication courses unavailable' },
];
let media, listeners;
beforeEach(() => {
  vi.clearAllMocks(); f.canRead = true; f.busy = false;
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2' };
  listeners = new Set(); media = { matches: false, media: '(min-width: 64rem)', addEventListener: (_event, fn) => listeners.add(fn), removeEventListener: (_event, fn) => listeners.delete(fn) };
  vi.spyOn(window, 'matchMedia').mockImplementation(query => query === media.media ? media : { matches: false, addEventListener() {}, removeEventListener() {} });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); window.__HMS_RUNTIME_CONFIG__ = runtime; });

function Harness({ item, full = true }) {
  const [patient] = useState(person);
  const routing = useChronicleWorkspaceRouting({ id: patientId, patientLocalId: patientId, pathname: '/synthetic-chronicle', search: '', navigate: f.refetch });
  const actions = useChronicleWorkspaceActions({ id: patientId, patient, patientForChronicle: patient, chartContextAdmissionId: caseId,
    clinicalPermissions: { can_view_full_clinical: full }, mobileWorkspaceContext: mobileContext, rustV2Mode: true,
    openChronicleWorkspace: routing.openChronicleWorkspace, slideOvers: routing.slideOvers, workspaceOptions: routing.workspaceOptions,
    setRequestedDischargeAdmissionId: f.refetch, setRequestedTreatmentSheetAdmissionId: f.refetch });
  const launch = item.workspace === 'admissionMove' ? actions.handleMoveAdmission : actions.handleViewMedicationCourses;
  return <><button type="button">Unrelated background action</button><button type="button" onClick={launch}>Open {item.title}</button>
    <ChronicleWorkspaceHost activeWorkspace={routing.slideOvers.activeSlideOver} workspaceContext={actions.workspaceContext} /></>;
}
async function openParent(item) {
  const events = userEvent.setup(); render(<Harness item={item} />);
  const opener = screen.getByRole('button', { name: `Open ${item.title}` }); await events.click(opener);
  const parent = await screen.findByRole('dialog', { name: item.title });
  await waitFor(() => expect(parent.contains(document.activeElement)).toBe(true));
  return { events, opener, parent };
}
async function openNested(item, value) {
  // Normal accessible lookup only. The pinned sibling implementation cannot
  // satisfy this ownership assertion; no hidden:true lookup/force-click bypass.
  const trigger = within(value.parent).getByRole('button', { name: 'Context' });
  expect(screen.getAllByRole('button', { name: 'Context' })).toHaveLength(1);
  expect(trigger.closest('[inert], [aria-hidden="true"]')).toBeNull();
  await value.events.click(trigger);
  const close = await screen.findByRole('button', { name: 'Close clinical context' });
  const child = close.closest('[role="dialog"]');
  expect(screen.getByRole('dialog', { name: item.contextTitle || item.title })).toBe(child);
  await waitFor(() => expect(close).toHaveFocus());
  expect(value.parent.closest('[aria-hidden="true"]')).not.toBeNull();
  expect(screen.queryByRole('button', { name: 'Unrelated background action' })).not.toBeInTheDocument();
  expect(document.body.style.pointerEvents).toBe('none');
  return { trigger, close, child };
}

describe.each(cases)('$workspace split workspace with a modal context dock', item => {
  it('keeps the sole Context trigger inside the real parent and reachable by normal Tab', async () => {
    const value = await openParent(item), trigger = within(value.parent).getByRole('button', { name: 'Context' });
    expect(within(value.parent).getByRole('button', { name: item.field })).toHaveFocus();
    const count = within(value.parent).getAllByRole('button').length + 2; let reached = document.activeElement === trigger;
    for (let index = 0; index < count && !reached; index++) { await value.events.tab(); reached = document.activeElement === trigger; }
    expect(reached).toBe(true); expect(screen.getAllByRole('button', { name: 'Context' })).toHaveLength(1);
    const reference = screen.getByRole('button', { name: 'Unrelated background action' });
    await value.events.click(reference);
    expect(reference).toHaveFocus();
    expect(screen.getByRole('dialog', { name: item.title })).toBe(value.parent);
    expect(value.parent).toHaveAttribute('data-chronicle-split');
    expect(value.parent).not.toHaveAttribute('aria-modal');
    expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeNull();
    expect(getComputedStyle(trigger).pointerEvents).not.toBe('none');
  });
  it.each(['Escape', 'close control', 'backdrop'])('closes the child by %s and restores access to the workspace and chart before returning to the opener', async method => {
    const value = await openParent(item), nested = await openNested(item, value);
    await value.events.tab(); expect(nested.close).toHaveFocus(); await value.events.tab({ shift: true }); expect(nested.close).toHaveFocus();
    if (method === 'Escape') await value.events.keyboard('{Escape}');
    else if (method === 'close control') await value.events.click(nested.close);
    else await value.events.click(nested.child.parentElement.querySelector('[data-slot="mobile-context-overlay"]'));
    await waitFor(() => expect(nested.child).not.toBeInTheDocument()); await waitFor(() => expect(nested.trigger).toHaveFocus());
    expect(screen.getByRole('dialog', { name: item.title })).toBe(value.parent);
    expect(value.parent.closest('[aria-hidden="true"]')).toBeNull(); expect(document.body.style.pointerEvents).not.toBe('none');
    const reference = screen.getByRole('button', { name: 'Unrelated background action' });
    await value.events.click(reference);
    expect(reference).toHaveFocus();
    expect(screen.getByRole('dialog', { name: item.title })).toBe(value.parent);
    await value.events.click(within(value.parent).getByRole('button', { name: item.close }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument()); await waitFor(() => expect(value.opener).toHaveFocus());
    expect(document.body.style.pointerEvents).not.toBe('none'); expect(f.mutate).not.toHaveBeenCalled();
    await value.events.click(value.opener); const next = await screen.findByRole('dialog', { name: item.title });
    expect(within(next).getAllByRole('button', { name: 'Context' })).toHaveLength(1); expect(screen.queryByRole('button', { name: 'Close clinical context' })).not.toBeInTheDocument();
  });
  it('returns focus to the actual launch opener when closing the programmatic parent directly', async () => {
    const value = await openParent(item); await value.events.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument()); await waitFor(() => expect(value.opener).toHaveFocus());
  });
  it('keeps a busy parent mounted when the top child consumes Escape', async () => {
    f.busy = true; const value = await openParent(item), nested = await openNested(item, value);
    await value.events.keyboard('{Escape}'); await waitFor(() => expect(nested.trigger).toHaveFocus());
    expect(screen.getByRole('dialog', { name: item.title })).toBe(value.parent);
    expect(within(value.parent).getByRole('button', { name: item.close })).toBeDisabled(); expect(f.mutate).not.toHaveBeenCalled(); expect(f.reset).not.toHaveBeenCalled();
  });
  it('falls back to the still-visible parent when desktop hides the embedded trigger', async () => {
    const value = await openParent(item), nested = await openNested(item, value);
    act(() => { media.matches = true; listeners.forEach(listener => listener({ matches: true, media: media.media })); });
    await waitFor(() => expect(nested.child).not.toBeInTheDocument()); await waitFor(() => expect(value.parent).toHaveFocus());
    expect(document.activeElement).not.toBe(nested.trigger); expect(screen.getByRole('dialog', { name: item.title })).toBe(value.parent);
  });
  it('does not mount context when the real parent refuses domain access and still returns to its opener', async () => {
    f.canRead = false; const events = userEvent.setup(); render(<Harness item={item} />);
    const opener = screen.getByRole('button', { name: `Open ${item.title}` }); await events.click(opener);
    await screen.findByRole('dialog', { name: item.unavailable }); expect(screen.queryByRole('button', { name: 'Context' })).not.toBeInTheDocument();
    expect(screen.queryByText('Explicit selected admission')).not.toBeInTheDocument(); await events.keyboard('{Escape}'); await waitFor(() => expect(opener).toHaveFocus());
  });
});
it('keeps the Host Full-denied branch free of clinical context and restores only its current opener', async () => {
  const item = cases[0], events = userEvent.setup(); render(<Harness item={item} full={false} />);
  const opener = screen.getByRole('button', { name: `Open ${item.title}` }); await events.click(opener);
  await screen.findByRole('dialog', { name: 'Clinical workspace unavailable' }); expect(screen.queryByRole('button', { name: 'Context' })).not.toBeInTheDocument();
  expect(screen.queryByText('Synthetic selected patient')).not.toBeInTheDocument(); await events.keyboard('{Escape}'); await waitFor(() => expect(opener).toHaveFocus());
});
