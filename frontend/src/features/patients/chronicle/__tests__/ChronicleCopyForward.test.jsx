import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { clockToken } from '@/features/auth/__tests__/clock-fixtures';
import { detail, encounterId, ids, patientId, receipt } from '@/features/clinical-notes/__tests__/fixtures';
import { createNoteDraftSession, NoteDraftSession } from '@/features/clinical-notes/noteDraftSession';
import { NotePatientContext } from '@/features/clinical-notes/NotePatientContext';
import { createClockHarness, json } from '@/features/laboratory/ordered-definition/__tests__/clockHarness';
import ChronicleWorkspaceHost from '../../components/ChronicleWorkspaceHost';
import ChronicleTimelinePanel from '../ChronicleTimelinePanel';
import { chronicleWriteTarget } from '../chronicleWriteTarget';
import { ChronicleClinicalPermissionsContext } from '../clinicalPermissions';
import { useChronicleWorkspaceActions } from '../useChronicleWorkspaceActions';
import { useChronicleWorkspaceRouting } from '../useChronicleWorkspaceRouting';

vi.mock('@/components/ui/sidebar', () => ({ useSidebar: () => ({ open: false, setOpen: vi.fn() }) }));

const patient = { id: patientId, name: 'Synthetic patient' };
const current = { id: encounterId, patient_id: patientId, status: 'in-progress' };
const prior = { id: ids[10], patient_id: patientId, status: 'completed' };
const source = { ...detail, id: ids[11], encounter_id: prior.id };
const entry = {
  id: source.id, patient_id: patientId, type: source.note_type, title: source.title,
  data: { note_id: source.id, version: source.version, preview: 'Synthetic preview…' },
};
const grants = { can_add_note: true, can_view_full_clinical: true };
const noteChart = { recentVitals: [], labResults: [], medications: [], problemSummaries: [] };
let harness;

afterEach(() => {
  cleanup();
  harness?.dispose();
});

function HistoricalRecord({ activeEncounter }) {
  const writableEncounter = chronicleWriteTarget(patientId, activeEncounter, null);
  const routing = useChronicleWorkspaceRouting({ id: patientId, patientLocalId: patientId });
  const { handleCopyNote, handleEditNote, workspaceContext } = useChronicleWorkspaceActions({
    ...routing, id: patientId, patientForChronicle: patient, rustV2Mode: true, clinicalPermissions: grants,
    activeEncounter, chartContextEncounter: prior, writableEncounter, writableAdmissionId: null,
  });
  return <ChronicleClinicalPermissionsContext.Provider value={grants}>
    <NotePatientContext.Provider value={{
      id: patientId, encounterId: writableEncounter?.id ?? null, encounterStatus: writableEncounter?.status ?? null,
    }}>
      <ChronicleTimelinePanel
        rustV2Mode patientId={patientId} activeEncounter={activeEncounter} selectedEncounter={prior}
        visitState={{ selectedEncounterId: prior.id, resolvedVisitScope: prior.id }} visitScopeOptions={[]}
        activeFilter="all" filteredEntries={[entry]} totalCount={1} expandedNoteIds={new Set([source.id])}
        groupedByEncounter={{ encounters: [] }} timelineState={{}}
        onCopyNote={handleCopyNote} onEditNote={handleEditNote}
      />
      <ChronicleWorkspaceHost activeWorkspace={routing.slideOvers.activeSlideOver} workspaceContext={{ ...workspaceContext, noteChart }} />
    </NotePatientContext.Provider>
  </ChronicleClinicalPermissionsContext.Provider>;
}

async function setup(activeEncounter) {
  const writes = [];
  harness = await createClockHarness((url, options) => {
    const path = new URL(url).pathname;
    if (options.method === 'POST') {
      const payload = JSON.parse(options.body);
      writes.push({ record: path.endsWith('/notes/record'), payload });
      return json(receipt({ kind: 'record', payload, actorId: harness.model.user.id }));
    }
    if (path.endsWith('/' + source.id)) return json(source);
    throw new Error('Unexpected read');
  });
  const token = clockToken({ ordinary: true });
  token.user.permissions.push('clinical_documentation.view', 'clinical_documentation.manage');
  token.user.features.push('encounters');
  token.user.patient_visibility.push('full_clinical');
  await harness.replaceToken(token);
  render(<MemoryRouter>
    <NoteDraftSession.Provider value={createNoteDraftSession()}>
      <HistoricalRecord activeEncounter={activeEncounter} />
    </NoteDraftSession.Provider>
  </MemoryRouter>, { wrapper: harness.Wrapper });
  await screen.findByText(source.body);
  return { events: userEvent.setup(), writes };
}

it('copies a focused historical note into an independent draft beside the readable source and saves only to the current visit', async () => {
  const { events, writes } = await setup(current);
  await events.click(screen.getByRole('button', { name: 'Focus view' }));
  const reader = within(await screen.findByRole('region', { name: 'Focused note' }));
  await events.click(await reader.findByRole('button', { name: 'Copy note' }));
  const draft = await screen.findByLabelText('Note', { exact: true });
  expect(draft.closest('[data-chronicle-draft]')).toBeVisible();
  expect(draft).toHaveValue(source.body);
  expect(screen.getByText(/Copied from/)).toBeVisible();
  const edited = 'Reviewed synthetic copy';
  fireEvent.change(draft, { target: { value: edited } });
  const search = screen.getByRole('searchbox', { name: 'Search timeline' });
  await events.click(search);
  expect(search).toHaveFocus();
  expect(screen.getByRole('group', { name: 'Record type' })).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'Visit focus' })).toBeEnabled();
  expect(reader.getByText(source.body)).toBeVisible();
  await events.click(reader.getByRole('button', { name: 'Back to record' }));
  expect(screen.getByText(source.body)).toBeVisible();
  expect(draft).toHaveValue(edited);
  await events.click(screen.getByRole('button', { name: 'Review note before saving' }));
  expect(writes).toEqual([]);
  await events.click(screen.getByLabelText('I confirmed this patient and reviewed the complete note.'));
  await events.click(screen.getByRole('button', { name: 'Save reviewed note' }));
  await screen.findByText(/Note saved/);
  expect(writes).toEqual([{ record: true, payload: expect.objectContaining({ body: edited, encounter_id: current.id }) }]);
});

it.each([prior, { ...current, admission_link_ambiguous: true }])(
  'keeps historical detail and amendment available without offering copy to an invalid destination %#', async active => {
    const { writes } = await setup(active);
    expect(screen.queryByRole('button', { name: 'Copy note' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Amend' })).toBeEnabled();
    expect(writes).toEqual([]);
  },
);
