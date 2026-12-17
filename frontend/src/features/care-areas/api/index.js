import { clinicalReadError, handleV2ApiError } from '@/lib/api/v2/errors';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { v2Api } from '@/lib/api/v2/client';

const EMPTY_MY_WORK = {
  generated_at: null,
  outpatient: {
    date: null,
    appointments: [],
    has_more_appointments: false,
    active_visits: [],
    has_more_active_visits: false,
  },
  inpatient: {
    assigned_wards: [],
    primary_ward_id: null,
    default_ward_id: null,
    can_view_all_wards: false,
  },
  emergency: {
    assigned_triage: [],
    has_more_assigned_triage: false,
    waiting_triage: [],
    has_more_waiting_triage: false,
  },
  patient_context: {
    recent_patients: [],
    has_more_recent_patients: false,
  },
};

function normalizeMyWork(response) {
  const data = response?.data && typeof response.data === 'object' ? response.data : response;
  if (!data || typeof data !== 'object') {
    return EMPTY_MY_WORK;
  }

  return {
    generated_at: data.generated_at || null,
    outpatient: {
      ...EMPTY_MY_WORK.outpatient,
      ...(data.outpatient || {}),
      appointments: Array.isArray(data.outpatient?.appointments) ? data.outpatient.appointments : [],
      active_visits: Array.isArray(data.outpatient?.active_visits) ? data.outpatient.active_visits : [],
    },
    inpatient: {
      ...EMPTY_MY_WORK.inpatient,
      ...(data.inpatient || {}),
      assigned_wards: Array.isArray(data.inpatient?.assigned_wards) ? data.inpatient.assigned_wards : [],
      can_view_all_wards: Boolean(data.inpatient?.can_view_all_wards),
    },
    emergency: {
      ...EMPTY_MY_WORK.emergency,
      ...(data.emergency || {}),
      assigned_triage: Array.isArray(data.emergency?.assigned_triage) ? data.emergency.assigned_triage : [],
      waiting_triage: Array.isArray(data.emergency?.waiting_triage) ? data.emergency.waiting_triage : [],
    },
    patient_context: {
      ...EMPTY_MY_WORK.patient_context,
      ...(data.patient_context || {}),
      recent_patients: Array.isArray(data.patient_context?.recent_patients)
        ? data.patient_context.recent_patients
        : [],
    },
  };
}

export const careAreasApi = {
  async singleActiveClinic({ signal } = {}) {
    if (!isRustV2ApiMode()) return null;
    // The clinic directory includes inactive rows. Never infer a sole clinic
    // from a partial page, a malformed response or today's appointments.
    const { data, page } = await v2Api.getClinics({ query: { limit: 2 }, signal });
    if (!Array.isArray(data) || data.length > 2 || page?.has_next !== false
      || page.next_cursor != null || data.some((row) => typeof row?.is_active !== 'boolean')) return null;
    const active = data.filter((row) => row.is_active);
    const id = active[0]?.id;
    return active.length === 1 && typeof id === 'string' && /^[\w-]+$/.test(id) ? id : null;
  },

  getMyWork: async (options = {}) => {
    if (!isRustV2ApiMode()) {
      return EMPTY_MY_WORK;
    }

    try {
      const response = await v2Api.getCareAreaMyWork({ signal: options.signal });
      return normalizeMyWork(response);
    } catch (error) {
      throw clinicalReadError(error, 'Failed to fetch care-area work');
    }
  },

  startOutpatientIntake: async (payload, options = {}) => {
    if (!isRustV2ApiMode()) {
      throw new Error('Outpatient intake is only available on Rust V2');
    }
    try {
      const response = await v2Api.postOutpatientIntake(payload, { signal: options.signal });
      return response?.data || response;
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw error;
      }
      throw new Error(handleV2ApiError(error, 'Failed to start outpatient intake'));
    }
  },

  startInpatientIntake: async (payload, options = {}) => {
    if (!isRustV2ApiMode()) {
      throw new Error('Inpatient intake is only available on Rust V2');
    }
    try {
      const response = await v2Api.postInpatientIntake(payload, { signal: options.signal });
      return response?.data || response;
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw error;
      }
      throw new Error(handleV2ApiError(error, 'Failed to start inpatient intake'));
    }
  },

  startEmergencyIntake: async (payload, options = {}) => {
    if (!isRustV2ApiMode()) {
      throw new Error('Emergency intake is only available on Rust V2');
    }
    try {
      const response = await v2Api.postEmergencyIntake(payload, { signal: options.signal });
      return response?.data || response;
    } catch (error) {
      if (error?.name === 'AbortError') {
        throw error;
      }
      throw new Error(handleV2ApiError(error, 'Failed to start emergency intake'));
    }
  },
};
