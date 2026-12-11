import { beforeEach, describe, expect, it, vi } from 'vitest';
import { v2Api } from '@/lib/api/v2/client';
import { noteTemplateHistoryApi } from './templateHistory';
import { noteWorkspaceApi } from './workspace';
import { listMedicalSummaryDrafts, readMedicalSummaryDraft } from './medicalSummaryDrafts';

vi.mock('@/lib/api/v2/client', () => ({ v2Api: { getPatientClinicalNotes: vi.fn() } }));
vi.mock('./templateHistory', () => ({ noteTemplateHistoryApi: { version: vi.fn() } }));
vi.mock('./workspace', () => ({ noteWorkspaceApi: { detail: vi.fn(), history: vi.fn() } }));

const id = (value) => `10000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const [patient, encounter, author, noteId, templateId, revisionId] = Array.from({ length: 6 }, (_, index) => id(index + 1));
const timestamp = '2026-12-10T09:00:00Z';
const listItem = { id: noteId, patient_id: patient, encounter_id: encounter, note_type: 'doctor_note', title: 'Discharge summary', version: 2, status: 'amended', updated_at: timestamp };
const pinned = { id: revisionId, template_id: templateId, version: 3, note_type: 'doctor_note', title: 'Summary template', body_template: 'Synthetic template' };
const note = { ...listItem, body: 'Synthetic reviewed summary', author_user_id: author, can_amend: true, template_revision: pinned };
const read = { patientId: patient, encounterId: encounter, actorId: author, source: { id: noteId, version: 2, updated_at: timestamp } };
const listEnvelope = (data) => ({ data, page: { has_next: false, next_cursor: null } });

beforeEach(() => {
  vi.resetAllMocks();
  noteWorkspaceApi.detail.mockResolvedValue(note);
  noteWorkspaceApi.history.mockResolvedValue({ rows: [{ version: 2, recorded_by_user_id: author }] });
  noteTemplateHistoryApi.version.mockResolvedValue({ ...pinned, is_active: true, current_template: { is_active: true } });
});

describe('saved medical discharge summaries', () => {
  it('uses one bounded encounter-scoped page and exposes only candidate metadata', async () => {
    v2Api.getPatientClinicalNotes.mockResolvedValue(listEnvelope([listItem, { ...listItem, id: id(8), title: 'Other doctor note' }]));
    const signal = new AbortController().signal;
    await expect(listMedicalSummaryDrafts(patient, encounter, { signal })).resolves.toEqual({
      rows: [{ id: noteId, version: 2, updated_at: timestamp }], cursor: null,
    });
    expect(v2Api.getPatientClinicalNotes).toHaveBeenCalledWith({ patient_id: patient }, {
      query: { encounter_id: encounter, limit: 15, cursor: undefined }, signal,
    });
  });

  it('rejects a page whose encounter or patient differs from the exact scope', async () => {
    v2Api.getPatientClinicalNotes.mockResolvedValue(listEnvelope([{ ...listItem, encounter_id: id(9) }]));
    await expect(listMedicalSummaryDrafts(patient, encounter)).rejects.toThrow(/could not be confirmed/);
  });

  it('requires the current immutable author and the selected active template version', async () => {
    const signal = new AbortController().signal;
    await expect(readMedicalSummaryDraft({ ...read, signal })).resolves.toEqual(note);
    expect(noteWorkspaceApi.history).toHaveBeenCalledWith(noteId, { limit: 1 }, { signal });
    expect(noteTemplateHistoryApi.version).toHaveBeenCalledWith(templateId, revisionId, { signal });
  });

  it('rejects a stale candidate or a revision last amended by a different user', async () => {
    await expect(readMedicalSummaryDraft({ ...read, source: { ...read.source, version: 1 } })).rejects.toThrow(/could not be confirmed/);
    noteWorkspaceApi.history.mockResolvedValue({ rows: [{ version: 2, recorded_by_user_id: id(9) }] });
    await expect(readMedicalSummaryDraft(read)).rejects.toThrow(/could not be confirmed/);
    expect(noteTemplateHistoryApi.version).not.toHaveBeenCalled();
  });

  it('rejects an inactive template or an unexpected pinned revision', async () => {
    noteTemplateHistoryApi.version.mockResolvedValueOnce({ ...pinned, is_active: false, current_template: { is_active: true } });
    await expect(readMedicalSummaryDraft(read)).rejects.toThrow(/could not be confirmed/);
    noteTemplateHistoryApi.version.mockResolvedValueOnce({ ...pinned, is_active: true, version: 4, current_template: { is_active: true } });
    await expect(readMedicalSummaryDraft(read)).rejects.toThrow(/could not be confirmed/);
  });
});
