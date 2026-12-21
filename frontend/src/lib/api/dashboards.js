import { apiClient, handleApiError } from '../api-client';
import { handleV2ApiError } from './v2/errors';
import { isRustV2ApiMode } from './v2/runtime';
import { v2Api } from './v2/client';

function buildQueryString(params = {}) {
  const cleanParams = Object.entries(params).reduce((acc, [key, value]) => {
    if (value === undefined || value === null || value === '') {
      return acc;
    }
    acc[key] = String(value);
    return acc;
  }, {});
  const queryString = new URLSearchParams(cleanParams).toString();
  return queryString ? `?${queryString}` : '';
}

function rethrowAbortError(error) {
  if (error?.name === 'AbortError') {
    throw error;
  }
}

function extractV2Snapshot(response) {
  return response?.data || {};
}

function projectionMeta(response, snapshot = {}) {
  const meta = response?.meta || {};
  const hasGeneratedAt = Object.prototype.hasOwnProperty.call(meta, 'generated_at');
  return {
    deployment_profile: snapshot.deployment_profile || null,
    generated_at: hasGeneratedAt ? meta.generated_at : (snapshot.generated_at ?? null),
    stale: Boolean(meta.is_stale ?? meta.stale ?? false),
    refresh_queued: Boolean(meta.refresh_queued ?? false),
  };
}

// Admin queries retain operational counts only. Do not forward patient-level
// alerts, drill-down links or arbitrary labels from a shared dashboard snapshot.
const adminMetrics = new Map([
  ['active_patients', 'Active Patients'],
  ['waiting_visits', 'Waiting Visits'],
  ['open_invoices', 'Open Invoices'],
]);

function adaptV2SnapshotToAdminSummary(response) {
  const snapshot = extractV2Snapshot(response);
  const rows = Array.isArray(snapshot.metrics) ? snapshot.metrics : [];
  return {
    metrics: rows.flatMap((row) => {
      const label = adminMetrics.get(row?.key);
      return label && Number.isSafeInteger(row.value) && row.value >= 0
        ? [{ key: row.key, label, value: row.value }]
        : [];
    }),
    meta: projectionMeta(response, snapshot),
  };
}

function adaptAdminCapacity(data) {
  if (!data) return null;
  const { ward_count, high_occupancy_wards } = data.summary ?? {};
  return {
    summary: { ward_count, high_occupancy_wards },
    wards: (data.wards ?? []).map(({ ward_id, ward_name, total_beds, occupied_beds, available_beds, occupancy_pct }) => ({
      ward_id, ward_name, total_beds, occupied_beds, available_beds, occupancy_pct,
    })),
  };
}

function adaptV2SnapshotToMyWork(response, params = {}) {
  const snapshot = extractV2Snapshot(response);
  return {
    date: params.date || new Date().toISOString().slice(0, 10),
    user_name: null,
    current_patient: null,
    upcoming: [],
    completed: [],
    metrics: snapshot.metrics || [],
    meta: projectionMeta(response, snapshot),
  };
}

function adaptV2AppointmentForDashboard(item = {}) {
  const patientName = item.patient_display_name || item.patient_name || 'Unknown Patient';
  return {
    ...item,
    patient: item.patient_id,
    patient_id: item.patient_id,
    patient_name: patientName,
    patient_display_name: patientName,
    patient_mrn: item.patient_code || '',
    patient_code: item.patient_code || '',
    practitioner_name: item.practitioner_display_name || item.practitioner_name || '',
    start_time: item.starts_at,
    end_time: item.ends_at,
  };
}

function adaptV2AppointmentsToClinicSchedule(response, params = {}) {
  const date = params.date || new Date().toISOString().slice(0, 10);
  const appointments = [];
  for (const item of response?.data || []) {
    const appointment = adaptV2AppointmentForDashboard(item);
    if (!params.date || appointment.start_time?.slice(0, 10) === params.date) {
      appointments.push(appointment);
    }
  }
  return {
    date,
    appointments,
    current_patient: appointments.find((appointment) => appointment.status === 'checked_in') || null,
    upcoming: appointments.filter((appointment) => appointment.status === 'scheduled'),
    completed: appointments.filter((appointment) => appointment.status === 'completed'),
  };
}

function unwrapV2List(response) {
  return Array.isArray(response?.data) ? response.data : [];
}

function adaptV2RecentPatient(item = {}) {
  return {
    id: item.id,
    full_name: item.display_name || 'Unknown Patient',
    mrn: item.patient_code || '',
    created_at: item.created_at,
    phone: item.phone || '',
    email: item.email || '',
  };
}

/**
 * Dashboards API service
 */
export const dashboardsApi = {
  /**
   * Get inpatient doctor dashboard data
   * @returns {Promise<Object>} Inpatient doctor dashboard data
   */
  getInpatientDashboard: async (params = {}) => {
    if (isRustV2ApiMode()) {
      throw new Error('The inpatient dashboard is unavailable in Rust V2');
    }
    try {
      return await apiClient.get('/dashboards/inpatient/', { signal: params.signal });
    } catch (error) {
      rethrowAbortError(error);
      throw new Error(handleApiError(error, 'Failed to fetch inpatient dashboard'));
    }
  },

  /**
   * Get receptionist dashboard data
   * @returns {Promise<Object>} Receptionist dashboard data
   */
  getReceptionistDashboard: async (params = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const date = params.date || new Date().toISOString().slice(0, 10);
        const { signal, reads } = params;
        // Each service has a separate grant. A check-in must not depend on billing access.
        const [appointmentsResponse, patientsResponse, billingResponse] = await Promise.all([
          reads?.appointments ? v2Api.getAppointments({ query: { date, limit: 50 }, signal }) : null,
          reads?.patients ? v2Api.getPatients({ query: { limit: 10, status: 'active' }, signal }) : null,
          reads?.billing ? v2Api.getBillingDashboardSummary({ signal }) : null,
        ]);
        const appointments = unwrapV2List(appointmentsResponse).map(adaptV2AppointmentForDashboard);
        const outstanding = billingResponse?.data?.outstanding_invoices ?? billingResponse?.data?.open_invoices;
        const checkedInCount = appointments.filter((appointment) => (
          appointment.status === 'checked_in' || appointment.status === 'checked-in'
        )).length;
        return {
          check_in_queue: appointments.filter((appointment) => appointment.status === 'scheduled'),
          recent_registrations: unwrapV2List(patientsResponse).map(adaptV2RecentPatient),
          todays_appointments: appointments,
          stats: {
            todays_appointments_count: appointments.length,
            checked_in_count: checkedInCount,
            pending_payments_count: Number.isSafeInteger(outstanding) && outstanding >= 0 ? outstanding : null,
          },
        };
      }
      return await apiClient.get('/dashboards/reception/');
    } catch (error) {
      rethrowAbortError(error);
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch receptionist dashboard'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch receptionist dashboard'));
    }
  },

  /**
   * Get outpatient doctor dashboard data (my work)
   * @param {Object} params - Query parameters (date, etc.)
   * @returns {Promise<Object>} Outpatient doctor dashboard data
   */
  getMyWorkDashboard: async (params = {}) => {
    try {
      if (isRustV2ApiMode()) {
        return adaptV2SnapshotToMyWork(
          await v2Api.getDashboardSnapshot({ signal: params.signal }),
          params,
        );
      }
      const endpoint = `/dashboards/my-work/${buildQueryString(params)}`;
      return await apiClient.get(endpoint);
    } catch (error) {
      rethrowAbortError(error);
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch my work dashboard'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch my work dashboard'));
    }
  },

  /**
   * Get clinic schedule dashboard data
   * @param {Object} params - Query parameters (date, practitioner_id, etc.)
   * @returns {Promise<Object>} Clinic schedule data
   */
  getClinicSchedule: async (params = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const scheduleDate = params.date || new Date().toISOString().slice(0, 10);
        return adaptV2AppointmentsToClinicSchedule(
          await v2Api.getAppointments({
            query: { date: scheduleDate, limit: 50 },
            signal: params.signal,
          }),
          { ...params, date: scheduleDate },
        );
      }
      const endpoint = `/dashboards/clinic/${buildQueryString(params)}`;
      return await apiClient.get(endpoint);
    } catch (error) {
      rethrowAbortError(error);
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch clinic schedule'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch clinic schedule'));
    }
  },

  /**
   * Get admin v2 dashboard summary payload
   * @param {Object} params - Query parameters (window, expand)
   * @returns {Promise<Object>} Admin dashboard v2 summary data
   */
  getAdminDashboardV2: async (params = {}, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        return adaptV2SnapshotToAdminSummary(
          await v2Api.getDashboardSnapshot({ signal: options.signal }),
        );
      }
      const endpoint = `/dashboards/admin-v2/${buildQueryString(params)}`;
      return await apiClient.get(endpoint, options);
    } catch (error) {
      rethrowAbortError(error);
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch admin dashboard summary'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch admin dashboard summary'));
    }
  },

  /**
   * Get admin v2 capacity section detail payload
   * @param {Object} params - Query parameters (window)
   * @returns {Promise<Object>} Admin dashboard v2 capacity detail
   */
  getAdminDashboardV2Capacity: async (params = {}, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        const response = await v2Api.getAdminDashboardV2Capacity({
          query: { limit: 8 },
          signal: options.signal,
        });
        return adaptAdminCapacity(response?.data);
      }
      const endpoint = `/dashboards/admin-v2/capacity/${buildQueryString(params)}`;
      return await apiClient.get(endpoint, options);
    } catch (error) {
      rethrowAbortError(error);
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch admin capacity details'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch admin capacity details'));
    }
  },

  /**
   * Get admin v2 workforce section detail payload
   * @param {Object} params - Query parameters (window)
   * @returns {Promise<Object>} Admin dashboard v2 workforce detail
   */
  getAdminDashboardV2Workforce: async (params = {}, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        return null;
      }
      const endpoint = `/dashboards/admin-v2/workforce/${buildQueryString(params)}`;
      return await apiClient.get(endpoint, options);
    } catch (error) {
      rethrowAbortError(error);
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch admin workforce details'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch admin workforce details'));
    }
  },

  /**
   * Get admin v2 compliance section detail payload
   * @param {Object} params - Query parameters (window)
   * @returns {Promise<Object>} Admin dashboard v2 compliance detail
   */
  getAdminDashboardV2Compliance: async (params = {}, options = {}) => {
    try {
      if (isRustV2ApiMode()) {
        return null;
      }
      const endpoint = `/dashboards/admin-v2/compliance/${buildQueryString(params)}`;
      return await apiClient.get(endpoint, options);
    } catch (error) {
      rethrowAbortError(error);
      if (isRustV2ApiMode()) {
        throw new Error(handleV2ApiError(error, 'Failed to fetch admin compliance details'));
      }
      throw new Error(handleApiError(error, 'Failed to fetch admin compliance details'));
    }
  },
};
