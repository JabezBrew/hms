import { webcrypto } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import TimelineEntry from '@/components/chronicle/TimelineEntry';
import TimelineNoteReader from '@/components/chronicle/TimelineNoteReader';
import { ChronicleClinicalPermissionsContext } from '@/features/patients/chronicle/clinicalPermissions';
import { safeStorage } from '@/lib/safe-storage';
import { AuthContext } from '@/lib/auth/AuthContext';
import { configureV2ApiClient, __resetV2ApiClientForTests, getV2ClientScopeKey } from '@/lib/api/v2/client';
import { authorizationIdentity } from '@/shared/lib/authorizationScope';
import { bindModeledNetworkGuard, ModeledReadOnlyModeProvider } from '@/tests/networkClockModel';
import { NotePatientContext } from '../NotePatientContext';
import { actorId, detail, encounterId, facilityId, history, ids, json, noteId, page, patientId, versionId } from './fixtures';

const originalRuntime = window.__HMS_RUNTIME_CONFIG__;
const permissions = { can_add_note: true, can_view_full_clinical: true };
const decision = { classification: 'onsite', access_allowed: true, read_only: false, policy_version: 1 };
const user = {
  id: actorId, facilityCode: 'HMS',
  adminAccess: { capabilities: ['patient.demographics.view', 'clinical_documentation.view', 'clinical_documentation.manage'] },
  accessContext: { facility_id: facilityId, active_profile: 'hospital', permission_version: 1, features: ['encounters'], patient_visibility: ['demographics', 'full_clinical'] },
};
const earlierId = ids[10];
const second = { ...history, id: ids[11], version: 2, edit_reason: 'Synthetic update' };
const third = { ...history, id: ids[12], version: 3, edit_reason: 'Second update' };
const note = {
  id: noteId, patient_id: patientId, type: 'doctor_note', title: detail.title,
  data: { note_id: noteId, version: 3, preview: 'Synthetic short preview…' },
};
const earlier = { ...note, id: earlierId, data: { note_id: earlierId, version: 1, preview: 'Earlier preview…' } };
const amendment = {
  ...note, id: second.id, type: 'note_amendment',
  data: { note_id: noteId, original_at: detail.created_at, version: 2, previous_version_id: versionId, edit_reason: second.edit_reason },
};
const saved = { ...detail, version: 3, body: 'Condition updated' };
const older = { ...detail, id: earlierId, body: 'Earlier protected narrative' };
const versions = [
  { ...history, body: 'Condition unchanged' },
  { ...second, body: 'Condition improved' },
  { ...third, body: saved.body },
];
let client;
let respond;
let requests;

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  __resetV2ApiClientForTests();
  window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost:8080/api/v2' };
  configureV2ApiClient({ getAccessToken: () => 'SYNTHETIC', getFacilityCode: () => 'HMS', canRefreshSession: () => false });
  const principal = { id: actorId, facility_id: facilityId, active_profile: 'hospital' };
  bindModeledNetworkGuard({ transportScope: getV2ClientScopeKey(), authorityScope: authorizationIdentity(user), principal })
    .update({ confirmed: true, decision });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  requests = [];
  respond = () => null;
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    const request = new URL(url);
    const id = request.pathname.split('/').at(-1);
    requests.push(id);
    expect(options.method).not.toBe('POST');
    const custom = respond(id, request, options);
    if (custom) return custom;
    if (id === noteId) return json({ data: saved });
    if (id === earlierId) return json({ data: older });
    if (id === 'history') return request.searchParams.get('cursor') ? page([history]) : page([third, second], 'v:2');
    return json({ data: versions.find(row => row.id === id) });
  }));
});
afterEach(() => {
  cleanup();
  safeStorage.remove('chronicle_reader_windows');
  client.clear();
  __resetV2ApiClientForTests();
  vi.unstubAllGlobals();
  window.__HMS_RUNTIME_CONFIG__ = originalRuntime;
});

function mount(entries, initial = {}) {
  const copy = vi.fn();
  const amend = vi.fn();
  const denied = vi.fn();
  let props = { permissions, patientId, wardId: ids[20], encounterStatus: 'in_progress', ...initial };
  const tree = () => <QueryClientProvider client={client}>
    <AuthContext.Provider value={{ user }}>
      <ModeledReadOnlyModeProvider network={{ confirmed: true, decision }}>
        <ChronicleClinicalPermissionsContext.Provider value={props.permissions}>
          <NotePatientContext.Provider value={{ id: props.patientId, encounterId, wardId: props.wardId, encounterStatus: props.encounterStatus, onNoteAccessDenied: denied }}>
            <div data-testid="record" style={{ overflowY: 'auto' }}>
              <TimelineNoteReader onCopyNote={copy} onEditNote={amend}>
                {entries.map(entry => <TimelineEntry key={entry.id} entry={entry} isNoteExpanded={props.expanded === entry.id ? true : undefined} />)}
              </TimelineNoteReader>
            </div>
            <textarea aria-label="Draft" defaultValue="First draft" />
          </NotePatientContext.Provider>
        </ChronicleClinicalPermissionsContext.Provider>
      </ModeledReadOnlyModeProvider>
    </AuthContext.Provider>
  </QueryClientProvider>;
  const view = render(tree());
  return { copy, amend, denied, update(values) { props = { ...props, ...values }; view.rerender(tree()); } };
}
const button = name => screen.getByRole('button', { name });
const focus = () => screen.findByRole('region', { name: 'Focused note' });

it('reads only the expanded note, supports keyboard expansion and restores reading position and the editor', async () => {
  const userEventSession = userEvent.setup();
  const { copy, amend } = mount([note, earlier], { expanded: noteId });
  await screen.findByText(saved.body);
  expect(screen.getByText(earlier.data.preview)).toBeVisible();
  expect(requests).toEqual([noteId]);
  button('Open note').focus();
  await userEventSession.keyboard('{Enter}');
  await screen.findByText(older.body);
  expect(requests).toEqual([noteId, earlierId]);
  const opener = screen.getAllByRole('button', { name: 'Focus view' })[1];
  const record = screen.getByTestId('record');
  record.scrollTop = 371;
  await userEventSession.click(opener);
  const panel = await focus();
  expect(button('Back to record')).toHaveFocus();
  expect(await within(panel).findByText(older.body)).toBeVisible();
  expect(opener).toBeVisible();
  expect(screen.getByText(saved.body)).toBeVisible();
  expect(screen.queryByRole('dialog')).toBeNull();
  const draft = screen.getByLabelText('Draft');
  await userEventSession.type(draft, ' continued');
  await userEventSession.click(within(panel).getByRole('button', { name: 'Copy note' }));
  await userEventSession.click(within(panel).getByRole('button', { name: 'Amend' }));
  expect(copy).toHaveBeenCalledWith(older);
  expect(amend).toHaveBeenCalledWith(older);
  record.scrollTop = 5;
  await userEventSession.click(button('Back to record'));
  expect(opener).toHaveFocus();
  expect(record.scrollTop).toBe(371);
  expect(draft).toHaveValue('First draft continued');
  expect(screen.getByText(older.body)).toBeVisible();
  await userEventSession.click(opener);
  await focus();
  await userEventSession.keyboard('{Escape}');
  expect(opener).toHaveFocus();
  expect(screen.queryByRole('region', { name: 'Focused note' })).toBeNull();
});

it('keeps independent floating notes open while the timeline and draft remain interactive', async () => {
  const events = userEvent.setup();
  mount([note, { ...earlier, type: 'nursing_note' }]);
  respond = id => id === earlierId ? json({ data: { ...older, note_type: 'nursing_note' } }) : null;
  const [first, next] = screen.getAllByRole('button', { name: 'Focus view' });
  await events.click(first);
  const reader = within(await focus());
  const body = await reader.findByText(saved.body);
  expect(body).toBeVisible();
  await events.click(reader.getByRole('button', { name: 'Minimize note' }));
  expect(body).not.toBeVisible();
  const draft = screen.getByLabelText('Draft');
  await events.type(draft, ' continued');
  await events.keyboard('{Escape}');
  expect(draft).toHaveFocus();
  await events.click(reader.getByRole('button', { name: 'Restore note' }));
  expect(body).toBeVisible();
  expect(next).toBeVisible();
  await events.click(next);
  const panels = screen.getAllByRole('region', { name: /^Focused note/ });
  expect(panels).toHaveLength(2);
  expect(await within(panels[1]).findByText(older.body)).toBeVisible();
  expect(body).toBeVisible();
  expect(within(panels[1]).queryByText(saved.body)).toBeNull();
  expect(requests).toEqual([noteId, earlierId]);
  expect(draft).toHaveValue('First draft continued');
  await events.keyboard('{Escape}');
  expect(next).toHaveFocus();
  expect(await focus()).toBe(panels[0]);
  expect(body).toBeVisible();
  await events.click(button('Back to record'));
  expect(first).toHaveFocus();
  expect(screen.queryByRole('region', { name: /^Focused note/ })).toBeNull();
  expect(draft).toHaveValue('First draft continued');
});

it('leaves other readers in place and restores each note independently in reverse opening order', async () => {
  mount([note, earlier]);
  const [first, next] = screen.getAllByRole('button', { name: 'Focus view' });
  const panels = () => screen.getAllByRole('region', { name: /^Focused note/ });
  const control = (panel, name) => within(panel).getByRole('button', { name });
  const geometry = panel => ['--reader-x', '--reader-y', '--window-width', '--window-height']
    .map(property => panel.style.getPropertyValue(property));
  function resize(panel, left, top, width, height) {
    panel.getBoundingClientRect = () => ({ left, top, width, height });
    fireEvent.keyDown(control(panel, 'Resize window'), { key: 'ArrowUp' });
  }
  fireEvent.click(first);
  const one = await focus();
  await within(one).findByText(saved.body);
  resize(one, 34, 22, 420, 380);
  const a = ['34px', '22px', '420px', '368px'];
  expect(geometry(one)).toEqual(a);
  fireEvent.click(next);
  await screen.findByText(older.body);
  const two = panels()[1];
  expect(geometry(one)).toEqual(a);
  expect(geometry(two)).toEqual(['', '', '', '']);
  resize(two, 474, 42, 330, 320);
  const b = ['474px', '42px', '330px', '308px'];
  expect(geometry(two)).toEqual(b);
  fireEvent.click(control(two, 'Minimize note'));
  expect(geometry(one)).toEqual(a);
  fireEvent.click(control(two, 'Restore note'));
  expect(geometry(two)).toEqual(b);
  fireEvent.click(control(one, 'Back to record'));
  expect(geometry(two)).toEqual(b);
  fireEvent.click(control(two, 'Back to record'));
  fireEvent.click(next);
  await waitFor(() => expect(geometry(panels()[0])).toEqual(b));
  fireEvent.click(first);
  await waitFor(() => expect(geometry(panels()[1])).toEqual(a));
  expect(geometry(panels()[0])).toEqual(b);
  const layouts = safeStorage.getJSON('chronicle_reader_windows');
  expect(layouts).toBeNull();
  for (const value of [actorId, facilityId, patientId, noteId, earlierId, saved.body, older.body]) {
    expect(JSON.stringify(layouts)).not.toContain(value);
  }
  fireEvent.click(control(panels()[1], 'Resize window'));
  expect(geometry(panels()[0])).toEqual(b);
  expect(geometry(panels()[1])).toEqual(['34px', '22px', '', '']);
});

it('opens another note without losing history, deduplicates notes and clears all windows on access loss', async () => {
  const { update } = mount([note, earlier]);
  const [first, secondOpener] = screen.getAllByRole('button', { name: 'Focus view' });
  fireEvent.click(first);
  const firstPanel = await focus();
  const one = within(firstPanel);
  await one.findByText(saved.body);
  expect(one.queryByRole('button', { name: /compare notes/i })).toBeNull();
  fireEvent.click(secondOpener);
  await screen.findByText(older.body);
  const panels = () => screen.getAllByRole('region', { name: /^Focused note/ });
  expect(panels()).toHaveLength(2);
  expect(one.getByText(saved.body)).toBeVisible();
  fireEvent.click(one.getByRole('button', { name: 'Edited · View history (3)' }));
  await one.findByText('Changes from version 2 to 3');
  const two = within(panels()[1]);
  fireEvent.click(two.getByRole('button', { name: 'Minimize note' }));
  expect(two.getByText(older.body)).not.toBeVisible();
  expect(one.getByText('Changes from version 2 to 3')).toBeVisible();
  fireEvent.click(secondOpener);
  expect(panels()).toHaveLength(2);
  expect(two.getByText(older.body)).toBeVisible();
  expect(two.getByRole('button', { name: 'Back to record' })).toHaveFocus();
  expect(requests.filter(id => id === earlierId)).toHaveLength(1);
  expect(requests.filter(id => id === noteId)).toHaveLength(1);
  update({ permissions: { can_view_full_clinical: false } });
  expect(screen.queryByRole('region', { name: /^Focused note/ })).toBeNull();
  expect(screen.queryByText(older.body)).toBeNull();
  expect(screen.queryByText('Changes from version 2 to 3')).toBeNull();
});

it('removes all windows when a second protected read is denied', async () => {
  const { denied } = mount([note, earlier]);
  const [first, next] = screen.getAllByRole('button', { name: 'Focus view' });
  fireEvent.click(first);
  await screen.findByText(saved.body);
  respond = id => id === earlierId ? json({ error: { code: 'patient_access_denied' } }, 403) : null;
  fireEvent.click(next);
  await screen.findByText(/Note access denied/);
  expect(denied).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('region', { name: /^Focused note/ })).toBeNull();
  expect(screen.queryByText(saved.body)).toBeNull();
});

it('drops the floating reference and late response when the patient changes', async () => {
  const { update } = mount([{ ...earlier, type: 'allied_health_note' }]);
  const pending = Promise.withResolvers();
  respond = () => pending.promise;
  fireEvent.click(button('Focus view'));
  await focus();
  await waitFor(() => expect(requests).toEqual([earlierId]));
  update({ patientId: ids[13] });
  await act(async () => pending.resolve(json({ data: older })));
  expect(screen.queryByRole('region', { name: 'Focused note' })).toBeNull();
  expect(screen.queryByText(older.body)).toBeNull();
  expect(screen.queryByText(earlier.data.preview)).toBeNull();
});

it('uses a fresh protected body for a collapsed copy and requires explicit amendment authority', async () => {
  const { copy } = mount([earlier]);
  respond = () => json({ data: { ...older, can_amend: false } });
  fireEvent.click(button('Copy note'));
  await waitFor(() => expect(copy).toHaveBeenCalledWith({ ...older, can_amend: false }));
  fireEvent.click(button('Open note'));
  await screen.findByText(older.body);
  expect(screen.queryByRole('button', { name: 'Amend' })).toBeNull();
  expect(requests).toEqual([earlierId, earlierId]);
});

it('rejects an outdated preview and drops late copy responses after a patient switch', async () => {
  const { copy, update } = mount([earlier]);
  respond = () => json({ data: { ...older, version: 2 } });
  fireEvent.click(button('Copy note'));
  await screen.findByText(/This note changed/);
  const pending = Promise.withResolvers();
  respond = () => pending.promise;
  fireEvent.click(button('Copy note'));
  await waitFor(() => expect(requests).toHaveLength(2));
  update({ patientId: ids[13] });
  await act(async () => pending.resolve(json({ data: older })));
  expect(copy).not.toHaveBeenCalled();
  expect(screen.queryByText(earlier.data.preview)).toBeNull();
});

it('cancels a delayed preview copy on transfer to another ward', async () => {
  const { copy, update } = mount([earlier]);
  const pending = Promise.withResolvers();
  respond = () => pending.promise;
  fireEvent.click(button('Copy note'));
  await waitFor(() => expect(requests).toHaveLength(1));
  update({ wardId: ids[21] });
  await act(async () => pending.resolve(json({ data: older })));
  expect(copy).not.toHaveBeenCalled();
  expect(button('Copy note')).toBeEnabled();
});

it('opens the precise linked update when that amendment falls outside the newest history page', async () => {
  respond = id => id === 'history' ? page([third], 'v:3') : null;
  mount([amendment]);
  fireEvent.click(button('View changes · v2'));
  const reader = await focus();
  await within(reader).findByText('Changes from version 1 to 2');
  await waitFor(() => expect(reader.querySelector('del')).toHaveTextContent('unchanged'));
  expect(reader.querySelector('ins')).toHaveTextContent('improved');
  expect(within(reader).getByText(/Removed text\./)).toBeInTheDocument();
  expect(within(reader).getByText(/Added text\./)).toBeInTheDocument();
  expect(reader).toHaveTextContent(second.edit_reason);
  expect(reader).toHaveTextContent(history.recorded_by_display_name);
  expect(requests).toEqual([noteId, 'history', second.id, versionId]);
  fireEvent.click(button('Recorded text'));
  expect(reader).toHaveTextContent(versions[1].body);
  fireEvent.click(button('Current note'));
  expect(await within(reader).findByText(saved.body)).toBeVisible();
  expect(screen.getByLabelText('Draft')).toHaveValue('First draft');
});

it('opens on latest changes and compares the last version on a page with the next page’s first version', async () => {
  mount([note]);
  fireEvent.click(button('Edited · View history (3)'));
  const panel = await focus();
  await within(panel).findByText('Changes from version 2 to 3');
  await waitFor(() => expect(panel.querySelector('ins')).toHaveTextContent('updated'));
  fireEvent.click(button(/Version 2 ·/));
  await within(panel).findByText('Changes from version 1 to 2');
  await waitFor(() => expect(panel.querySelector('ins')).toHaveTextContent('improved'));
  expect(requests.filter(id => id === 'history')).toHaveLength(2);
  fireEvent.click(button('Older versions'));
  await within(panel).findByText(versions[0].body);
  expect(button('Previous versions')).toBeEnabled();
  for (const query of client.getQueryCache().getAll()) {
    const key = JSON.stringify(query.queryKey);
    for (const text of [noteId, patientId, second.id, older.body, saved.body, second.edit_reason]) expect(key).not.toContain(text);
  }
});

it('fails closed when an exact immutable version has the wrong number', async () => {
  mount([amendment]);
  respond = id => id === second.id ? json({ data: { ...versions[1], version: 3 } }) : null;
  fireEvent.click(button('View changes · v2'));
  await screen.findByText(/selected version could not be confirmed/);
  expect(screen.queryByText(versions[1].body)).toBeNull();
  expect(screen.queryByText(/Changes from version/)).toBeNull();
});

it.each([noteId, 'history', versionId])('clears all previews and protected content on a denied read at stage %#', async deniedId => {
  const { denied } = mount([amendment, earlier]);
  respond = id => id === deniedId ? json({ error: { code: 'patient_access_denied' } }, 403) : null;
  fireEvent.click(button('View changes · v2'));
  await screen.findByText(/Note access denied/);
  expect(denied).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(earlier.data.preview)).toBeNull();
  expect(screen.queryByText(second.edit_reason)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Copy note' })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Focused note' })).toBeNull();
});

it('removes protected content and controls on downgrade, and blocks copy to a closed encounter', async () => {
  const { update } = mount([note, amendment], { encounterStatus: 'finished', expanded: noteId });
  await screen.findByText(saved.body);
  expect(screen.queryByRole('button', { name: 'Copy note' })).toBeNull();
  fireEvent.click(button('Focus view'));
  await focus();
  update({ permissions: { can_view_full_clinical: false, can_add_note: true } });
  expect(screen.queryByText(saved.body)).toBeNull();
  expect(screen.queryByText(amendment.data.edit_reason)).toBeNull();
  expect(screen.queryByRole('region', { name: 'Focused note' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Amend' })).toBeNull();
});

it('keeps numeric free text literal in the protected reader', async () => {
  respond = () => json({ data: { ...older, body: '1.00' } });
  mount([earlier], { expanded: earlierId });
  expect(await screen.findByText('1.00')).toBeVisible();
});

it('rejects a linked update whose original does not match the current patient before reading history', async () => {
  respond = () => json({ data: { ...saved, patient_id: ids[23] } });
  mount([amendment]);
  fireEvent.click(button('View changes · v2'));
  await screen.findByText(/Note unavailable/);
  expect(requests).toEqual([noteId]);
  expect(screen.queryByText(saved.body)).toBeNull();
});

it('withholds stale detail and draft actions until a read confirms the listed version', async () => {
  respond = () => json({ data: detail });
  mount([note], { expanded: noteId });
  await screen.findByText(/predates the listed version/);
  expect(screen.queryByText(detail.body)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Copy note' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Amend' })).toBeNull();
  respond = () => null;
  fireEvent.click(button('Reload note'));
  await screen.findByText(saved.body);
  expect(button('Copy note')).toBeEnabled();
});

async function compareAcrossPages(onPairRead) {
  fireEvent.click(button('Edited · View history (3)'));
  const panel = await focus();
  const reader = within(panel);
  await reader.findByText('Changes from version 2 to 3');
  await waitFor(() => expect(panel.querySelector('ins')).toHaveTextContent('updated'));
  fireEvent.click(reader.getByRole('button', { name: 'Compare versions' }));
  const newest = () => reader.getByRole('button', { name: /Version 3 ·/ });
  fireEvent.click(newest());
  expect(newest()).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(reader.getByRole('button', { name: 'Older versions' }));
  const oldest = await reader.findByRole('button', { name: /Version 1 ·/ });
  expect(requests).not.toContain(versionId);
  if (onPairRead) respond = onPairRead;
  fireEvent.click(oldest);
  return panel;
}

it('compares nonadjacent versions across history pages in chronological order and exits comparison', async () => {
  mount([note]);
  const panel = await compareAcrossPages();
  const reader = within(panel);
  await reader.findByText('Changes from version 1 to 3');
  await waitFor(() => expect(panel.querySelector('del')).toHaveTextContent('unchanged'));
  expect(panel.querySelector('ins')).toHaveTextContent('updated');
  expect(panel).not.toHaveTextContent('improved');
  expect(requests.filter(id => id === versionId)).toHaveLength(1);
  expect(requests.filter(id => id === second.id)).toHaveLength(1);
  fireEvent.click(reader.getByRole('button', { name: 'Recorded text' }));
  expect(await reader.findByText(saved.body)).toBeVisible();
  fireEvent.click(reader.getByRole('button', { name: 'Cancel comparison' }));
  expect(await reader.findByRole('button', { name: 'Compare versions' })).toBeEnabled();
  expect(screen.getByLabelText('Draft')).toHaveValue('First draft');
});

it('rejects a mismatched earlier version in a nonadjacent comparison and retries that exact read', async () => {
  mount([note]);
  const panel = await compareAcrossPages(id => id === versionId ? json({ data: { ...versions[0], version: 2 } }) : null);
  await within(panel).findByText(/earlier version could not be confirmed/);
  expect(panel.querySelector('del, ins')).toBeNull();
  expect(panel).not.toHaveTextContent('unchanged');
  respond = () => null;
  fireEvent.click(within(panel).getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(panel.querySelector('del')).toHaveTextContent('unchanged'));
  expect(requests.filter(id => id === versionId)).toHaveLength(2);
});

it.each([versionId, third.id])('clears protected content on access denial for nonadjacent comparison side %#', async deniedId => {
  const { denied } = mount([note]);
  await compareAcrossPages(id => id === deniedId ? json({ error: { code: 'patient_access_denied' } }, 403) : null);
  await screen.findByText(/Note access denied/);
  expect(denied).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('region', { name: 'Focused note' })).toBeNull();
  expect(screen.queryByText(note.data.preview)).toBeNull();
});

async function openChanges(before, after) {
  respond = id => {
    if (id === second.id) return json({ data: { ...second, body: before } });
    if (id === third.id) return json({ data: { ...third, body: after } });
    return null;
  };
  mount([note]);
  fireEvent.click(button('Edited · View history (3)'));
  const panel = await focus();
  await within(panel).findByText('Changes from version 2 to 3');
  return panel;
}

it('shows phrases, new and removed fields, and collapses unchanged sections in a structured comparison', async () => {
  const shared = { subjective: 'Unchanged narrative', objective: ['Stable'] };
  const panel = await openChanges(
    JSON.stringify({ ...shared, assessment: 'Mobility is unchanged.', follow_up: false }, null, 2),
    JSON.stringify({ ...shared, assessment: 'Mobility has improved.', score: 0 }),
  );
  const reader = within(panel);
  await reader.findByText('3 sections changed');
  const section = name => reader.getByRole('heading', { name }).parentElement;
  expect(section('Assessment').querySelector('del')).toHaveTextContent('is unchanged');
  expect(section('Assessment').querySelector('ins')).toHaveTextContent('has improved');
  expect(section('Follow Up').querySelector('del')).toHaveTextContent('false');
  expect(section('Score').querySelector('ins')).toHaveTextContent('0');
  const summary = reader.getByText('2 unchanged sections');
  expect(summary.parentElement.open).toBe(false);
  fireEvent.click(summary);
  expect(reader.getByText('Unchanged narrative')).toBeVisible();
  expect(reader.getByText('Objective · Item 1')).toBeVisible();
  fireEvent.click(button('Recorded text'));
  expect(reader.getByText('Mobility has improved.')).toBeVisible();
  expect(panel.querySelector('del, ins')).toBeNull();
  fireEvent.click(button('Compare versions'));
  fireEvent.click(button(/Version 3 ·/));
  fireEvent.click(button(/Version 2 ·/));
  await reader.findByText('3 sections changed');
  expect(within(button(/Version 2 ·/)).getByText('A')).toBeVisible();
  expect(within(button(/Version 3 ·/)).getByText('B')).toBeVisible();
});

it('preserves the literal recorded digits when JSON parsing would round a historical value', async () => {
  const after = '{"reading":1.00000000000000001}';
  const panel = await openChanges('{"reading":1.00}', after);
  await waitFor(() => expect(panel.querySelector('ins')).toHaveTextContent('00000000000000001'));
  fireEvent.click(button('Recorded text'));
  expect(within(panel).getByText(after)).toBeVisible();
});

it('identifies identical recorded text without marking any words as edited', async () => {
  const panel = await openChanges('Unchanged', 'Unchanged');
  expect(await within(panel).findByText('No change to the recorded text.')).toBeVisible();
  expect(panel.querySelector('del, ins')).toBeNull();
});

it('remembers separate reader and minimized positions on reopen and honors a position reset', async () => {
  const events = userEvent.setup();
  mount([note]);
  await events.click(button('Focus view'));
  const panel = await focus();
  await within(panel).findByText(saved.body);
  const handle = button('Move window');
  handle.focus();
  await events.keyboard('{ArrowRight}');
  expect(panel.style.getPropertyValue('--reader-x')).toBe('12px');
  await events.click(button('Minimize note'));
  button('Move window').focus();
  await events.keyboard('{Shift>}{ArrowDown}{/Shift}');
  expect(panel.style.getPropertyValue('--minimized-y')).toBe('48px');
  await events.click(button('Restore note'));
  expect(panel.style.getPropertyValue('--reader-x')).toBe('12px');
  await events.click(within(panel).getByRole('button', { name: 'Edited · View history (3)' }));
  await within(panel).findByText('Changes from version 2 to 3');
  expect(panel.style.getPropertyValue('--reader-x')).toBe('12px');
  button('Move window').focus();
  await events.keyboard('{Enter}');
  expect(panel.style.getPropertyValue('--reader-x')).toBe('');
  await events.keyboard('{ArrowDown}{Escape}');
  await events.click(button('Focus view'));
  const reopened = await focus();
  expect(reopened.style.getPropertyValue('--reader-y')).toBe('12px');
  expect(reopened.style.getPropertyValue('--minimized-y')).toBe('48px');
  button('Move window').focus();
  await events.keyboard('{Enter}{Escape}');
  await events.click(button('Focus view'));
  expect((await focus()).style.getPropertyValue('--reader-y')).toBe('');
});

it('keeps a custom reader size through history and minimize, with keyboard resize and reset', async () => {
  const events = userEvent.setup();
  mount([note]);
  await events.click(button('Focus view'));
  const panel = await focus();
  await within(panel).findByText(saved.body);
  panel.getBoundingClientRect = () => ({ left: 50, top: 70, width: 480, height: 400 });
  const handle = button('Resize window');
  handle.focus();
  await events.keyboard('{Shift>}{ArrowUp}{/Shift}');
  expect(panel.style.getPropertyValue('--window-height')).toBe('352px');
  expect(panel).toHaveAttribute('data-resized');
  await events.click(within(panel).getByRole('button', { name: 'Edited · View history (3)' }));
  await within(panel).findByText('Changes from version 2 to 3');
  await events.click(button('Minimize note'));
  expect(screen.queryByRole('button', { name: 'Resize window' })).toBeNull();
  await events.click(button('Restore note'));
  expect(panel.style.getPropertyValue('--window-height')).toBe('352px');
  expect(requests.filter(id => id === noteId)).toHaveLength(1);
  await events.click(button('Back to record'));
  await events.click(button('Focus view'));
  const reopened = await focus();
  expect(reopened).toHaveAttribute('data-resized');
  expect(reopened.style.getPropertyValue('--window-height')).toBe('352px');
  expect(reopened.style.getPropertyValue('--window-width')).toBe('480px');
  expect(reopened.style.getPropertyValue('--reader-x')).toBe('50px');
  button('Resize window').focus();
  await events.keyboard('{Enter}{Escape}');
  await events.click(button('Focus view'));
  const reset = await focus();
  expect(reset.style.getPropertyValue('--window-height')).toBe('');
  expect(reset).not.toHaveAttribute('data-resized');
  expect(reset.style.getPropertyValue('--reader-x')).toBe('50px');
});

it('keeps history and version labels off an original note in preview, expanded and focused views', async () => {
  mount([earlier]);
  const noHistory = () => {
    expect(screen.queryByRole('button', { name: /history/i })).toBeNull();
    expect(screen.queryByText(/^Version 1$/i)).toBeNull();
  };
  noHistory();
  fireEvent.click(button('Open note'));
  await screen.findByText(older.body);
  noHistory();
  fireEvent.click(button('Focus view'));
  await within(await focus()).findByText(older.body);
  noHistory();
  expect(requests).not.toContain('history');
});

it('shows the first amendment once and opens the original versus edited comparison', async () => {
  respond = id => {
    if (id === noteId) return json({ data: { ...saved, version: 2, body: versions[1].body } });
    if (id === 'history') return page([second, history]);
    return null;
  };
  mount([{ ...note, data: { ...note.data, version: 2 } }]);
  const label = 'Edited · View history (2)';
  expect(button(label)).toBeVisible();
  fireEvent.click(button('Open note'));
  await screen.findByText(versions[1].body);
  expect(screen.queryByText('Version 2')).toBeNull();
  fireEvent.click(button(label));
  const panel = await focus();
  await within(panel).findByText('Changes from version 1 to 2');
  await waitFor(() => expect(panel.querySelector('ins')).toHaveTextContent('improved'));
  fireEvent.click(button('Current note'));
  expect(await within(panel).findByRole('button', { name: label })).toBeVisible();
});

it('uses the confirmed version if the timeline still lists the original note', async () => {
  mount([{ ...note, data: { ...note.data, version: 1 } }]);
  expect(screen.queryByRole('button', { name: /history/i })).toBeNull();
  fireEvent.click(button('Open note'));
  expect(await screen.findByRole('button', { name: 'Edited · View history (3)' })).toBeVisible();
});
