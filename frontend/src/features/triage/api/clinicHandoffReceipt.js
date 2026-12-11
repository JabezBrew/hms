import { validId } from '@/features/appointments/services/model';

const DIGEST = /^[0-9a-f]{64}$/;
const UTC_TIMESTAMP = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/;

// The stored Rust fingerprint serializes DateTime<Utc> as RFC 3339 using
// AutoSi (zero, three, six, or nine fractional digits). Preserve sub-ms input.
function serializedTime(time) {
  const match = typeof time === 'string' && UTC_TIMESTAMP.exec(time);
  if (!match) return null;
  const [, seconds, fraction = ''] = match;
  const significant = fraction.replace(/0+$/, '');
  if (!significant) return seconds + 'Z';
  return seconds + '.' + significant.padEnd(Math.ceil(significant.length / 3) * 3, '0') + 'Z';
}

export async function clinicHandoffInputDigest(input) {
  const { client_request_id, clinic_id, service_id, session_id, practitioner_user_id, starts_at, ends_at, overbook_reason, manual_booking_reason } = input ?? {};
  const start = serializedTime(starts_at);
  const end = serializedTime(ends_at);
  if (![client_request_id, clinic_id, service_id].every(validId)
    || ![session_id, practitioner_user_id].every((id) => id == null || validId(id))
    || ![overbook_reason, manual_booking_reason].every((reason) => reason == null || typeof reason === 'string')
    || !start || !end) return null;
  // The original fingerprint already stored by migration 044 covers this
  // exact field order, the unchanged reason bytes, and deserialized UUIDs.
  const wire = {
    client_request_id: client_request_id.toLowerCase(),
    clinic_id: clinic_id.toLowerCase(),
    service_id: service_id.toLowerCase(),
    session_id: session_id?.toLowerCase() ?? null,
    practitioner_user_id: practitioner_user_id?.toLowerCase() ?? null,
    starts_at: start,
    ends_at: end,
    overbook_reason: overbook_reason ?? null,
    manual_booking_reason: manual_booking_reason ?? null,
  };
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(wire)));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function originalClinicHandoffReceipt(data, { triageId, requestId, principal, patientId, visitId }) {
  if (!validId(principal?.id) || !validId(principal.facility_id)
    || !validId(data?.patient_id) || !validId(data.visit_id) || !validId(data.appointment_id)
    || !validId(triageId) || !validId(requestId) || !DIGEST.test(data.input_digest)
    || data.triage_id !== triageId || data.client_request_id !== requestId
    || data.recorded_by_user_id !== principal.id || data.facility_id !== principal.facility_id
    || (patientId != null && data.patient_id !== patientId) || (visitId != null && data.visit_id !== visitId)) {
    throw new Error('The original clinic handoff could not be confirmed.');
  }
  return data;
}
