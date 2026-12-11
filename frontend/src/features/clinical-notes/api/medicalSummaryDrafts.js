import { v2Api } from '@/lib/api/v2/client';
import { validDate, validId } from '../model';
import { noteTemplateHistoryApi } from './templateHistory';
import { noteWorkspaceApi } from './workspace';

const PAGE_SIZE = 15;
const KNOWN_STATUSES = ['draft', 'signed', 'amended'];
const SUMMARY_STATUSES = ['draft', 'amended'];
const unavailable = () => new Error('The saved medical discharge summary could not be confirmed.');

function isSummary(row) {
  return row.note_type === 'doctor_note' && row.title.toLowerCase() === 'discharge summary'
    && SUMMARY_STATUSES.includes(row.status);
}

export async function listMedicalSummaryDrafts(patientId, encounterId, { cursor, signal } = {}) {
  if (!validId(patientId) || !validId(encounterId)) throw unavailable();
  const response = await v2Api.getPatientClinicalNotes({ patient_id: patientId }, {
    query: { encounter_id: encounterId, limit: PAGE_SIZE, cursor },
    signal,
  });
  const rows = response?.data;
  const page = response?.page;
  if (!Array.isArray(rows) || rows.length > PAGE_SIZE || !page || typeof page.has_next !== 'boolean'
    || new Set(rows.map((row) => row?.id)).size !== rows.length
    || (page.has_next && (!rows.length || typeof page.next_cursor !== 'string' || !page.next_cursor || page.next_cursor === cursor))
    || (!page.has_next && page.next_cursor !== null)) throw unavailable();
  if (rows.some((row) => !validId(row?.id) || row.patient_id !== patientId || row.encounter_id !== encounterId
    || typeof row.title !== 'string' || !KNOWN_STATUSES.includes(row.status)
    || !Number.isSafeInteger(row.version) || row.version < 1 || !validDate(row.updated_at))) throw unavailable();
  return {
    rows: rows.filter(isSummary).map(({ id, version, updated_at }) => ({ id, version, updated_at })),
    cursor: page.has_next ? page.next_cursor : null,
  };
}

export async function readMedicalSummaryDraft({ patientId, encounterId, actorId, source, signal }) {
  if (!validId(patientId) || !validId(encounterId) || !validId(actorId) || !validId(source?.id)) throw unavailable();
  const [note, history] = await Promise.all([
    noteWorkspaceApi.detail(source.id, patientId, { signal }),
    noteWorkspaceApi.history(source.id, { limit: 1 }, { signal }),
  ]);
  const current = history.rows[0];
  const pinned = note.template_revision;
  if (note.encounter_id !== encounterId || note.author_user_id !== actorId || !note.can_amend || !isSummary(note)
    || note.version !== source.version || note.updated_at !== source.updated_at || !note.body.trim()
    || current?.version !== note.version || current.recorded_by_user_id !== actorId
    || pinned?.note_type !== 'doctor_note') throw unavailable();
  const revision = await noteTemplateHistoryApi.version(pinned.template_id, pinned.id, { signal });
  if (!revision.is_active || !revision.current_template.is_active
    || revision.note_type !== pinned.note_type || revision.version !== pinned.version
    || revision.title !== pinned.title || revision.body_template !== pinned.body_template) throw unavailable();
  return note;
}
