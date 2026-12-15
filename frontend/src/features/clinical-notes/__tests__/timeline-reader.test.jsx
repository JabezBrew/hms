import { webcrypto } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import TimelineEntry from '@/components/chronicle/TimelineEntry';
import TimelineNoteReader from '@/components/chronicle/TimelineNoteReader';
import { ChronicleClinicalPermissionsContext } from '@/features/patients/chronicle/clinicalPermissions';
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
  expect(screen.queryByRole('dialog')).toBeNull();
  const draft = screen.getByLabelText('Draft');
  await userEventSession.type(draft, ' continued');
  await userEventSession.click(button('Copy note'));
  await userEventSession.click(button('Amend'));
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
  fireEvent.click(button('Version history (3)'));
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
