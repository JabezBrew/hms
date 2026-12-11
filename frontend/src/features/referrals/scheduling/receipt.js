import { validId } from '../consultations/model';

const digestPattern = /^[0-9a-f]{64}$/;
const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const nullableId = value => value === null || validId(value);

export async function scheduleInputDigest(input) {
  const reviewed = [input.expected_referral_updated_at, input.starts_at, input.ends_at,
    input.session_id, input.service_id, input.clinic_id, input.practitioner_user_id,
    input.overbook_reason, input.manual_booking_reason];
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(reviewed)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function scheduleReceipt(data, { target, actorId, requestId, digest, input, original = false }) {
  const invalid = () => new Error('The original referral booking receipt could not be confirmed.');
  const appointment = data?.appointment;
  if (!validId(actorId) || !validId(requestId) || data?.client_request_id !== requestId || data.patient_id !== target.patientId
      || data.referral_id !== target.id || data.recorded_by_user_id !== actorId || !digestPattern.test(data.input_digest)
      || (digest && data.input_digest !== digest) || !date(data.recorded_at) || typeof data.replayed !== 'boolean' || (original && data.replayed)
      || !validId(appointment?.id) || ![appointment.clinic_id, appointment.session_id, appointment.service_id, appointment.practitioner_user_id].every(nullableId)
      || !date(appointment.starts_at) || !date(appointment.ends_at) || Date.parse(appointment.ends_at) <= Date.parse(appointment.starts_at)
      || typeof appointment.overbook_reason_present !== 'boolean' || typeof appointment.manual_booking_reason_present !== 'boolean'
      || Object.hasOwn(appointment, 'overbook_reason') || Object.hasOwn(appointment, 'manual_booking_reason')) throw invalid();
  if (input && (appointment.starts_at !== input.starts_at || appointment.ends_at !== input.ends_at
      || appointment.session_id !== (input.session_id ?? null) || (input.clinic_id && appointment.clinic_id !== input.clinic_id)
      || appointment.service_id !== (input.service_id ?? null) || (input.practitioner_user_id && appointment.practitioner_user_id !== input.practitioner_user_id)
      || appointment.overbook_reason_present !== Boolean(input.overbook_reason)
      || appointment.manual_booking_reason_present !== Boolean(input.manual_booking_reason?.trim()))) throw invalid();
  return data;
}
