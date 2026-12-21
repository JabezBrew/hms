import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { createClockHarness, json } from '@/features/laboratory/ordered-definition/__tests__/clockHarness';
import { ids, order } from '@/features/laboratory/ordered-definition/__tests__/fixtures';
import { clockToken } from '@/features/auth/__tests__/clock-fixtures';
import { detail, receipt } from '@/features/clinical-notes/__tests__/fixtures';
import { createNoteDraftSession, draftDestination, NoteDraftSession } from '@/features/clinical-notes/noteDraftSession';
import { getWriteUncertaintySnapshot } from '@/lib/api/v2/writeUncertainty';
import { emitOnboardingEvent } from '@/features/onboarding';
import ChronicleWorkspaceHost from '../../components/ChronicleWorkspaceHost';
import { ChronicleClinicalPermissionsContext } from '../clinicalPermissions';
import { useChronicleWorkspaceActions } from '../useChronicleWorkspaceActions';
import ChronicleNoteOrderPanel from '../ChronicleNoteOrderPanel';

vi.mock('@/features/onboarding', () => ({ emitOnboardingEvent: vi.fn() }));

// Real note and lab forms, generated V2 transport, synthetic HTTP responses.
const patient = { id: ids[1], name: 'Synthetic patient' };
const encounter = { id: ids[5], status: 'in-progress', ward_id: ids[3] };
const prior = { id: ids[2], status: 'completed', ward_id: ids[0] };
const grants = { can_view_full_clinical: true, can_add_note: true, can_order_labs: true };
const panel = { id: ids[6], name: 'Synthetic panel', is_active: true };
const page = { limit: 100, has_next: false, next_cursor: null };
const response = () => json({ ...order(), encounter_id: encounter.id, status: 'ordered' });
const draft = 'Synthetic note before and after ordering.';
let harness;
afterEach(() => {
  cleanup();
  harness?.dispose();
  vi.clearAllMocks();
});

function Chart({ narrow, clinicalPermissions = grants, refetch, close, history, destination = encounter, admissionId = ids[7] }) {
  const { handleOrderLabs, workspaceContext } = useChronicleWorkspaceActions({
    id: patient.id, patientForChronicle: patient, rustV2Mode: true, clinicalPermissions,
    writableEncounter: destination, writableAdmissionId: admissionId,
    chartContextEncounter: history ? null : prior, isAllVisitsScope: history,
    refetchTimeline: refetch, slideOvers: { activeSlideOver: 'note', close },
  });
  const noteChart = { onOrderLabs: clinicalPermissions.can_order_labs ? handleOrderLabs : undefined,
    recentVitals: [], labResults: [], medications: [], problemSummaries: [] };
  return <ChronicleClinicalPermissionsContext.Provider value={clinicalPermissions}>
    {workspaceContext.noteOrder && <ChronicleNoteOrderPanel workspaceContext={workspaceContext} />}
    <div hidden={Boolean(narrow && workspaceContext.noteOrder)}>
      <ChronicleWorkspaceHost activeWorkspace="note" workspaceContext={{ ...workspaceContext, noteChart }} />
    </div>
  </ChronicleClinicalPermissionsContext.Provider>;
}

async function setup(onOrder = response) {
  const writes = [];
  harness = await createClockHarness((url, options) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/test-catalog')) return json([], page);
    if (path.endsWith('/panels')) return json([panel], page);
    if (options.method !== 'POST') throw new Error('Unexpected read');
    const payload = JSON.parse(options.body);
    writes.push(payload);
    if (path.endsWith('/orders')) return onOrder();
    if (path.endsWith('/notes/record')) {
      const saved = receipt({ kind: 'record', payload, actorId: harness.model.user.id });
      saved.note.patient_id = patient.id;
      return json(saved);
    }
    throw new Error('Unexpected write');
  });
  const token = clockToken({ ordinary: true });
  token.user.permissions.push('clinical_documentation.manage', 'clinical_documentation.view', 'laboratory.order.manage');
  token.user.features.push('encounters', 'laboratory');
  token.user.patient_visibility.push('full_clinical');
  await harness.replaceToken(token);
  const session = createNoteDraftSession();
  const refetch = vi.fn(), close = vi.fn();
  const tree = props => <MemoryRouter>
    <NoteDraftSession.Provider value={session}>
      <Chart refetch={refetch} close={close} {...props} />
    </NoteDraftSession.Provider>
  </MemoryRouter>;
  const view = render(tree(), { wrapper: harness.Wrapper });
  const events = userEvent.setup();
  const field = await screen.findByLabelText('Note', { exact: true });
  fireEvent.change(screen.getByLabelText('Note title'), { target: { value: detail.title } });
  fireEvent.change(field, { target: { value: draft } });
  field.focus();
  field.setSelectionRange(13, 15, 'backward');
  field.scrollTop = 132;
  return { events, writes, refetch, close, field, update: props => view.rerender(tree(props)) };
}

async function startOrder(events) {
  await events.click(screen.getByRole('button', { name: 'Order labs' }));
  return screen.findByRole('checkbox', { name: /Synthetic panel panel/ });
}

async function reviewOrder(events) {
  await events.click(await startOrder(events));
  await events.click(screen.getByRole('button', { name: 'Next' }));
  fireEvent.change(screen.getByLabelText(/Indication/), { target: { value: 'Synthetic indication' } });
  await events.click(screen.getByRole('button', { name: 'Next' }));
  return screen.getByRole('button', { name: 'Submit Order' });
}

function expectResumed(field) {
  expect(screen.getByLabelText('Note', { exact: true })).toBe(field);
  expect(field).toHaveFocus();
  expect(field).toHaveValue(draft);
  expect([field.selectionStart, field.selectionEnd, field.selectionDirection, field.scrollTop]).toEqual([13, 15, 'backward', 132]);
}

it('places one lab order beside the same live editor and returns to its selection', async () => {
  const { events, writes, field, update, refetch, close } = await setup();
  update({ history: true });
  const submit = await reviewOrder(events);
  expect(field).toBeEnabled();
  expect(screen.getByRole('button', { name: 'Review note before saving' })).toBeDisabled();
  const launcher = screen.getByRole('button', { name: 'Order labs' });
  fireEvent.keyDown(launcher, { ctrlKey: true, key: 'Enter' });
  fireEvent.keyDown(field, { key: 'PageUp' });
  expect(writes).toHaveLength(0);
  fireEvent.click(submit);
  fireEvent.click(submit);
  await waitFor(() => expect(refetch).toHaveBeenCalledOnce());
  expect(writes).toEqual([expect.objectContaining({ patient_id: patient.id, encounter_id: encounter.id, panel_ids: [panel.id] })]);
  expect(JSON.stringify(writes)).not.toContain(draft);
  expect(emitOnboardingEvent).toHaveBeenCalledWith('labs.order_created', { success: true });
  expect(close).not.toHaveBeenCalled();
  expectResumed(field);
});

it('keeps Escape local to the active pane and dismisses a nested priority menu before the order', async () => {
  const { events, field, close, writes } = await setup();
  await events.click(await startOrder(events));
  await events.click(screen.getByRole('button', { name: 'Next' }));
  const priority = screen.getByRole('combobox', { name: /Priority/ });
  field.focus();
  await events.keyboard('{Escape}');
  expect(priority).toBeInTheDocument();
  expect(field).toHaveFocus();

  priority.focus();
  await events.keyboard('{ArrowDown}');
  await screen.findByRole('listbox');
  await events.keyboard('{Escape}');
  await waitFor(() => expect(priority).toHaveFocus());
  expect(screen.queryByRole('listbox')).toBeNull();
  await events.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: 'Order Labs' })).toBeNull();
  expect(field).toHaveFocus();
  expect(field).toHaveValue(draft);
  expect(close).not.toHaveBeenCalled();
  expect(writes).toHaveLength(0);
});

it('cancels by keyboard on narrow screens and a later note save makes only the note request', async () => {
  const { events, writes, field, update } = await setup();
  update({ narrow: true });
  const scroller = field.closest('[data-chronicle-draft]');
  expect(scroller.scrollTop).toBe(0);
  await startOrder(events);
  expect(field).not.toBeVisible();
  scroller.scrollTop = 30;
  field.scrollTop = 0;
  field.setSelectionRange(0, 0);
  await events.keyboard('{Escape}');
  expectResumed(field);
  expect(scroller.scrollTop).toBe(0);
  await events.click(screen.getByRole('button', { name: 'Review note before saving' }));
  await events.click(screen.getByLabelText('I confirmed this patient and reviewed the complete note.'));
  await events.click(screen.getByRole('button', { name: 'Save reviewed note' }));
  await screen.findByText(/Note saved/);
  expect(writes).toEqual([expect.objectContaining({ body: draft, encounter_id: encounter.id })]);
});

it('preserves the draft after a definitive refusal and cancellation', async () => {
  const { events, field, refetch, writes } = await setup(() => new Response(
    JSON.stringify({ error: { code: 'laboratory_order_blocked', message: 'Synthetic refusal' } }),
    { status: 409, headers: { 'content-type': 'application/json' } },
  ));
  const submit = await reviewOrder(events);
  await events.click(submit);
  await waitFor(() => expect(submit).toBeEnabled());
  await events.click(screen.getByRole('button', { name: 'Cancel' }));
  expectResumed(field);
  expect(refetch).not.toHaveBeenCalled();
  expect(writes).toHaveLength(1);
});

it('does not retry or acknowledge a lost placement when returning to the draft', async () => {
  const { events, field, writes } = await setup(() => { throw new Error('Synthetic lost response'); });
  const submit = await reviewOrder(events);
  await events.click(submit);
  await screen.findByText(/Order placement could not be confirmed/);
  expect(submit).toBeDisabled();
  await events.click(screen.getByRole('button', { name: 'Back to draft' }));
  expectResumed(field);
  const retry = await reviewOrder(events);
  await events.click(retry);
  await screen.findByText(/Order blocked. Review the previous change/);
  expect(retry).toBeDisabled();
  expect(getWriteUncertaintySnapshot().entries).toHaveLength(1);
  expect(writes).toHaveLength(1);
});

it('keeps the most recent editor position if typing continues during order selection', async () => {
  const { events, field, writes } = await setup();
  await startOrder(events);
  field.focus();
  fireEvent.change(field, { target: { value: draft + ' Continuing.' } });
  field.setSelectionRange(17, 17);
  field.scrollTop = 205;
  await events.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(field).toHaveFocus();
  expect(field).toHaveValue(draft + ' Continuing.');
  expect([field.selectionStart, field.selectionEnd, field.scrollTop]).toEqual([17, 17, 205]);
  expect(writes).toHaveLength(0);
});

it.each([
  ['encounter', { destination: { ...encounter, id: ids[4] } }],
  ['ward', { destination: { ...encounter, ward_id: ids[4] } }],
  ['admission', { admissionId: ids[4] }],
])('never transfers an open order on a refreshed %s', async (_, changed) => {
  const { events, field, update, writes } = await setup();
  const submit = await reviewOrder(events);
  update({ destination: { ...encounter }, history: true });
  expect(submit).toBeInTheDocument();
  expect(field).toBeEnabled();
  update(changed);
  expect(submit).not.toBeInTheDocument();
  expect(screen.getByLabelText('Note', { exact: true })).toHaveValue('');
  update({});
  expect(screen.queryByRole('dialog', { name: 'Order Labs' })).not.toBeInTheDocument();
  expect(writes).toHaveLength(0);
});

it('passes only opaque tickets, rejecting mismatched or late copy and amendment callbacks', () => {
  const session = createNoteDraftSession();
  const wrapper = ({ children }) => <NoteDraftSession.Provider value={session}>{children}</NoteDraftSession.Provider>;
  const open = vi.fn();
  const source = { ...detail, patient_id: patient.id, encounter_id: prior.id };
  const props = { rustV2Mode: true, patientForChronicle: patient, clinicalPermissions: grants, writableEncounter: encounter,
    writableAdmissionId: ids[7], chartContextEncounter: prior, openChronicleWorkspace: open };
  const hook = renderHook(value => useChronicleWorkspaceActions(value), { initialProps: props, wrapper });
  const first = hook.result.current;
  first.handleCopyNote({ ...source, patient_id: ids[4] });
  first.handleEditNote({ ...source, can_amend: false });
  hook.rerender({ ...props, writableAdmissionId: ids[4] });
  first.handleCopyNote(source);
  // A historical visit is not a fallback for missing or rejected startup proof.
  for (const writableEncounter of [null, undefined]) {
    hook.rerender({ ...props, writableEncounter, writableAdmissionId: null });
    hook.result.current.handleCopyNote(source);
  }
  expect(open).not.toHaveBeenCalled();
  hook.rerender(props);
  hook.result.current.handleCopyNote(source);
  hook.result.current.handleEditNote(source);
  const key = draftDestination({ patientId: patient.id, encounterId: encounter.id, admissionId: ids[7], wardId: encounter.ward_id });
  const [copy, amendment] = [...session.read(key).items];
  expect(copy[1].source).toBeNull();
  expect(amendment[1].source).toEqual(source);
  expect(open.mock.calls).toEqual([copy, amendment].map(([requestId]) => ['note', { noteDraft: { requestId } }]));
});

it('withdraws the panel on permission loss and ignores a late result', async () => {
  let finish;
  const { events, field, writes, update, refetch } = await setup(() => new Promise(resolve => { finish = resolve; }));
  const submit = await reviewOrder(events);
  await events.click(submit);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  update({ clinicalPermissions: { ...grants, can_order_labs: false } });
  expect(screen.queryByRole('button', { name: 'Order labs' })).not.toBeInTheDocument();
  expect(screen.queryByRole('dialog', { name: 'Order Labs' })).not.toBeInTheDocument();
  await act(async () => { finish(response()); });
  update({});
  expect(refetch).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog', { name: 'Order Labs' })).not.toBeInTheDocument();
  expect(field).toHaveValue(draft);
});
