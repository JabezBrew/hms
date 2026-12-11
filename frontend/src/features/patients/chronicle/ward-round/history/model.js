const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const validHistoryId = value => typeof value === 'string' && UUID.test(value);
export const historyUnavailable = () => new Error('The saved round and current access could not be confirmed.');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const sections = ['interval_history', 'examination', 'assessment', 'plan'];
const writes = ['can_edit_draft', 'can_commit', 'can_add_prescription', 'can_order_labs', 'can_create_nursing_task', 'can_request_discharge'];
const validArtifact = value => object(value) && validHistoryId(value.resource_id)
  && typeof value.resource_type === 'string' && typeof value.title === 'string';

function recordedInstant(value) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(value);
  if (!match) return false;
  const [year, month, day, hour, minute, second, offsetHour, offsetMinute] = match.slice(1).map(part => Number(part || 0));
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1]
    && hour < 24 && minute < 60 && second < 60 && offsetHour < 24 && offsetMinute < 60;
}

// A history read is bound to patient/round, independently of the active editor's
// selected admission. This projection does not weaken editor/receipt validation.
export function wardRoundHistory(value, { patientId, roundId }) {
  if (!validHistoryId(patientId) || !validHistoryId(roundId) || !object(value)
    || value.id !== roundId || value.patient_id !== patientId || !validHistoryId(value.admission_case_id)
    || value.status !== 'committed' || !Number.isSafeInteger(value.version) || value.version < 1
    || !recordedInstant(value.signed_at) || !(value.signed_by_user_id === null || validHistoryId(value.signed_by_user_id))
    || !recordedInstant(value.created_at) || !recordedInstant(value.updated_at)
    || !(value.rendered_note === null || typeof value.rendered_note === 'string')
    || !object(value.permissions) || value.permissions.can_view !== true || value.permissions.read_only !== true
    || !writes.every(key => value.permissions[key] === false)
    || !object(value.note_sections) || !sections.every(key => value.note_sections[key] === null || typeof value.note_sections[key] === 'string')
    || !Array.isArray(value.note_sections.clinical_readiness_blockers)
    || !value.note_sections.clinical_readiness_blockers.every(item => typeof item === 'string')
    || !Array.isArray(value.artifacts) || value.artifacts.length > 100 || !value.artifacts.every(validArtifact)) throw historyUnavailable();
  return Object.freeze({ id: value.id, patientId: value.patient_id, admissionId: value.admission_case_id,
    version: value.version, signedAt: value.signed_at, signedByUserId: value.signed_by_user_id,
    narrative: value.rendered_note,
    artifacts: Object.freeze(value.artifacts.map(artifact => Object.freeze({
      key: `${artifact.resource_type}:${artifact.resource_id}`,
      title: artifact.title,
    }))),
    sections: Object.freeze({ ...Object.fromEntries(sections.map(key => [key, value.note_sections[key]])),
      clinical_readiness_blockers: Object.freeze([...value.note_sections.clinical_readiness_blockers]) }),
  });
}
