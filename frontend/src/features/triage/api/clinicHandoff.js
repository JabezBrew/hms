import { v2Api, v2ApiWithResponseValidation } from '@/lib/api/v2/client';
import { serviceApi } from '@/features/appointments/services/api';
import { validId } from '@/features/appointments/services/model';
import { serviceName } from '@/features/appointments/services/presentation';
import { originalClinicHandoffReceipt } from './clinicHandoffReceipt';

function validateHandoffResult(data, entry) {
  if (data?.triage_id !== entry.id || data.visit_id !== entry.visit_id || !validId(data.appointment_id)) {
    throw new Error('The triage handoff could not be confirmed.');
  }
}

export async function getClinicHandoff(entry, signal) {
  const { data } = await v2Api.getTriageClinicHandoff({ id: entry.id }, { signal });
  if (data !== null) validateHandoffResult(data, entry);
  return data;
}

// Handoff receipts prove the link. Only the current appointment can say
// whether it has since been cancelled or completed.
export async function getLinkedAppointmentStatus(entry, appointmentId, signal) {
  const { data } = await v2Api.getAppointmentById({ id: appointmentId }, { signal });
  if (data?.id !== appointmentId || !entry.patient_id || data.patient_id !== entry.patient_id
    || !['scheduled', 'checked_in', 'completed', 'cancelled'].includes(data.status)) {
    throw new Error('Linked appointment status is unavailable.');
  }
  return data.status;
}

export async function bookClinicHandoff(entry, input, signal) {
  const api = v2ApiWithResponseValidation(({ data }) => validateHandoffResult(data, entry));
  const { data } = await api.postTriageClinicHandoff({ id: entry.id }, input, { signal });
  validateHandoffResult(data, entry);
  return data;
}

export async function getOriginalClinicHandoff(entry, principal, requestId, signal) {
  // The transport grants review evidence as it processes this receipt.
  // Bind it to the selected episode before that evidence can be recorded.
  const expected = {
    triageId: entry.id,
    patientId: entry.patient_id,
    visitId: entry.visit_id,
    principal,
    requestId,
  };
  const api = v2ApiWithResponseValidation(envelope => {
    if (!envelope || 'error' in envelope) throw new Error('The original clinic handoff could not be confirmed.');
    originalClinicHandoffReceipt(envelope.data, expected);
  });
  const response = await api.getTriageClinicHandoffReceipt({ id: entry.id, client_request_id: requestId }, { signal });
  return { response, receipt: response.data };
}

export async function getClinicHandoffOptions(kind, cursor, signal) {
  const options = { query: { cursor, limit: 25 }, signal };
  const response = kind === 'clinics' ? await v2Api.getClinics(options) : await v2Api.getSchedulingServices(options);
  const { data, page } = response;
  if (!Array.isArray(data) || data.length > 25 || typeof page?.has_next !== 'boolean'
    || (page.has_next && (!data.length || typeof page.next_cursor !== 'string' || !page.next_cursor || page.next_cursor === cursor))) {
    throw new Error('Booking choices could not be confirmed.');
  }
  const active = data.filter((item) => item?.is_active === true && validId(item.id) && typeof item.name === 'string');
  return {
    data: active.map((item) => ({ ...item, label: kind === 'services' ? serviceName(item) : item.name || 'Unnamed clinic' })),
    nextCursor: page.has_next ? page.next_cursor : null,
  };
}

export async function getClinicHandoffSlots({ clinic, service, date }, signal) {
  const { data } = await v2Api.getSchedulingAvailability({
    query: { clinic_id: clinic.id, service_id: service.id, start_date: date, limit: 100 },
    signal,
  });
  if (!Array.isArray(data?.slots)) throw new Error('Appointment availability could not be confirmed.');
  return data.slots.filter((slot) => slot?.clinic_id === clinic.id
    && validId(slot.session_id) && (slot.practitioner_user_id === null || validId(slot.practitioner_user_id))
    && typeof slot.id === 'string' && typeof slot.start === 'string' && slot.start.slice(0, 10) === date
    && Date.parse(slot.start) > Date.now() && Date.parse(slot.end) > Date.parse(slot.start)
    && ['free', 'overbook_available'].includes(slot.status));
}

export async function recheckClinicHandoff(entry, { clinic, service, date, slot }, signal) {
  const [current, clinicEnvelope, freshService, freshSlots] = await Promise.all([
    getClinicHandoff(entry, signal),
    v2Api.getClinicById({ id: clinic.id }, { signal }),
    serviceApi.get(service.id, { signal }),
    slot ? getClinicHandoffSlots({ clinic, service, date }, signal) : [],
  ]);
  const freshClinic = clinicEnvelope.data;
  if (current || freshClinic?.id !== clinic.id || !freshClinic.is_active || freshClinic.name !== clinic.name
    || !freshService.is_active || freshService.name !== service.name
    || freshService.default_duration_minutes !== service.default_duration_minutes) return false;
  return !slot || freshSlots.some((fresh) => fresh.id === slot.id && fresh.session_id === slot.session_id
    && fresh.start === slot.start && fresh.end === slot.end && fresh.status === slot.status
    && fresh.session_name === slot.session_name && fresh.practitioner_user_id === slot.practitioner_user_id);
}
