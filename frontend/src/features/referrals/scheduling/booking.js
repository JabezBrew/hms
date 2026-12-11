import { v2Api, v2ApiWithResponseValidation } from '@/lib/api/v2/client';
import { assertWriteRecoveryReadCurrent } from '@/lib/api/v2/writeUncertainty';
import { validId } from '../consultations/model';
import { scheduleInputDigest, scheduleReceipt } from './receipt';

export function canScheduleReferral(referral, target) {
  return referral?.id === target.id && referral.patient_id === target.patientId
    && ['sent', 'accepted'].includes(referral.status) && referral.scheduled_appointment_id === null
    && typeof referral.updated_at === 'string' && Number.isFinite(Date.parse(referral.updated_at));
}

export function bookableSlots(slots, clinicId, date) {
  return (Array.isArray(slots) ? slots : []).filter(slot => slot?.clinic_id === clinicId && validId(slot.session_id)
    && (slot.practitioner_user_id === null || validId(slot.practitioner_user_id))
    && typeof slot.id === 'string' && typeof slot.session_name === 'string'
    && ['free', 'overbook_available'].includes(slot.status)
    && typeof slot.start === 'string' && typeof slot.end === 'string'
    && slot.start.slice(0, 10) === date && Date.parse(slot.start) > Date.now() && Date.parse(slot.end) > Date.parse(slot.start));
}

export function reviewedBooking(slot, serviceId, reason) {
  return {
    clinic_id: slot.clinic_id,
    session_id: slot.session_id,
    service_id: serviceId,
    practitioner_user_id: slot.practitioner_user_id,
    starts_at: slot.start,
    ends_at: slot.end,
    ...(slot.status === 'overbook_available' ? { overbook_reason: reason.trim() } : {}),
  };
}

export function fetchReferralSlots(clinicId, serviceId, date, signal) {
  return v2Api.getSchedulingAvailability({ query: { clinic_id: clinicId, service_id: serviceId, start_date: date, limit: 100 }, signal })
    .then(response => response.data.slots);
}

const path = target => ({ patient_id: target.patientId, referral_id: target.id });

export async function scheduleReviewedReferral(target, actorId, input, signal) {
  const requestId = input.client_request_id;
  const digest = await scheduleInputDigest(input);
  const api = v2ApiWithResponseValidation(({ data }) => { scheduleReceipt(data, { target, actorId, requestId, digest, input }); });
  return api.postReferralScheduleCommand(path(target), input, { signal });
}

export async function getOriginalReferralBooking(target, actorId, requestId, signal) {
  const response = await v2Api.getReferralScheduleRequestReceipt({ ...path(target), request_id: requestId }, { signal });
  const receipt = scheduleReceipt(response?.data, { target, actorId, requestId, original: true });
  assertWriteRecoveryReadCurrent(response);
  return { receipt, assertCurrent: () => assertWriteRecoveryReadCurrent(response) };
}
