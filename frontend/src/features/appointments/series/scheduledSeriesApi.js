import { v2ApiWithResponseValidation } from '@/lib/api/v2/client';

const states = new Set(['staged', 'booked', 'cancelled', 'blocked']);
const idPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const isId = (value) => typeof value === 'string' && idPattern.test(value);
const isTime = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const time = (value) => Date.parse(value);

export const validSchedulerIdentity = (value) => isId(value) && value !== '00000000-0000-0000-0000-000000000000';

function requireProjection(condition) {
  if (!condition) throw new Error('The scheduled booking response could not be confirmed.');
}

function validateAutomation(value, expected) {
  requireProjection(Number.isSafeInteger(value?.version) && value.version >= 0
    && typeof value.enabled === 'boolean'
    && (value.service_identity_id === null || isId(value.service_identity_id)));
  if (expected) requireProjection(value.version === expected.expected_version + 1
    && value.enabled === expected.enabled
    && value.service_identity_id?.toLowerCase() === expected.service_identity_id.toLowerCase());
}

function validateSchedule(value, expected) {
  requireProjection(isId(value?.id) && isId(value.patient_id) && isId(value.clinic_id) && isId(value.service_id)
    && isTime(value.reviewed_at) && isTime(value.execute_at) && isTime(value.expires_at)
    && time(value.execute_at) < time(value.expires_at) && states.has(value.state)
    && (value.state === 'booked' ? isId(value.booking_series_id) : value.booking_series_id === null)
    && (value.failure_code === null || typeof value.failure_code === 'string')
    && (value.blocking_reason === null || typeof value.blocking_reason === 'string')
    && Array.isArray(value.occurrences) && value.occurrences.length >= 2 && value.occurrences.length <= 50);
  requireProjection(value.occurrences.every((row, index, rows) => isId(row?.session_id)
    && (row.practitioner_user_id === null || isId(row.practitioner_user_id))
    && isTime(row.starts_at) && isTime(row.ends_at) && time(row.starts_at) < time(row.ends_at)
    && time(row.starts_at) >= (index ? time(rows[index - 1].ends_at) : time(value.expires_at))));
  if (expected) requireProjection(value.patient_id === expected.patient_id
    && value.clinic_id === expected.clinic_id && value.service_id === expected.service_id
    && time(value.execute_at) === time(expected.execute_at) && time(value.expires_at) === time(expected.expires_at)
    && value.occurrences.length === expected.occurrences.length
    && value.occurrences.every((row, index) => {
      const original = expected.occurrences[index];
      return row.session_id === original.session_id && row.practitioner_user_id === original.practitioner_user_id
        && time(row.starts_at) === time(original.starts_at) && time(row.ends_at) === time(original.ends_at);
    }));
}

const settingsReader = v2ApiWithResponseValidation((response) => validateAutomation(response?.data));

export function validateScheduleReceipt(receipt, { requestId, patientId, principal }) {
  requireProjection(isId(requestId) && isId(patientId) && isId(principal?.id) && isId(principal?.facility_id)
    && receipt?.client_request_id === requestId.toLowerCase()
    && receipt.facility_id === principal.facility_id.toLowerCase()
    && receipt.recorded_by_user_id === principal.id.toLowerCase());
  validateSchedule(receipt.schedule);
  requireProjection(receipt.schedule.patient_id === patientId.toLowerCase());
}

export const scheduledSeriesApi = {
  async automation({ signal } = {}) {
    return (await settingsReader.getAppointmentSeriesAutomation({ signal })).data;
  },
  async updateAutomation(payload, { signal } = {}) {
    const api = v2ApiWithResponseValidation((response) => validateAutomation(response?.data, payload));
    return (await api.putAppointmentSeriesAutomation(payload, { signal })).data;
  },
  async list(patientId, cursor, { signal } = {}) {
    const limit = 10;
    const api = v2ApiWithResponseValidation((value) => {
      requireProjection(Array.isArray(value?.data) && value.data.length <= limit
        && typeof value.page?.has_next === 'boolean'
        && (!value.page.has_next || typeof value.page.next_cursor === 'string' && Boolean(value.page.next_cursor)));
      for (const row of value.data) {
        validateSchedule(row);
        requireProjection(row.patient_id === patientId);
      }
    });
    return api.getAppointmentSeriesSchedules({ query: { patient_id: patientId, limit, ...(cursor ? { cursor } : {}) }, signal });
  },
  async schedule(payload, { signal } = {}) {
    const api = v2ApiWithResponseValidation((response) => validateSchedule(response?.data, payload));
    try {
      return (await api.postAppointmentSeriesSchedule(payload, { signal })).data;
    } catch (error) {
      if (error.name === 'AbortError' || (error.status >= 400 && error.status < 500
        && !String(error.data?.error?.code || '').endsWith('_unconfirmed'))) throw error;
      const unknown = new Error('Check the scheduled bookings or retry this same reviewed request.', { cause: error });
      unknown.name = 'AppointmentSeriesUnconfirmedError';
      throw unknown;
    }
  },
  async receipt(expected, { signal } = {}) {
    const api = v2ApiWithResponseValidation((response) => validateScheduleReceipt(response?.data, expected));
    const { requestId, patientId } = expected;
    return api.getAppointmentSeriesScheduleByRequest({ client_request_id: requestId }, { query: { patient_id: patientId }, signal });
  },
  async revoke(id, { signal } = {}) {
    const api = v2ApiWithResponseValidation((response) => {
      validateSchedule(response?.data);
      requireProjection(response.data.id === id && response.data.state === 'cancelled');
    });
    return (await api.postAppointmentSeriesScheduleRevoke({ id }, { signal })).data;
  },
};
