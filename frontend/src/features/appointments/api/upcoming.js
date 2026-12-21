import { getAuthJSON } from '@/lib/auth-storage';
import { apiClient } from '@/lib/api-client';
import { v2Api } from '@/lib/api/v2/client';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { ROLE_GROUPS } from '@/shared/constants/roles';

async function legacyReminders(user, signal) {
  const asOf = new Date().toISOString();
  const practitioner = user.practitioner_id || user.practitioner?.id;
  // The legacy API only enforces personal scheduling for these two roles.
  if (!practitioner && !['doctor', 'nurse'].includes(user.role)) {
    return { asOf, total: 0, appointments: [] };
  }
  const params = new URLSearchParams({
    date: 'gt ' + asOf, status: 'booked', _sort: 'start', _limit: '5',
    ...(practitioner && { practitioner }),
  });
  const bundle = await apiClient.get('/appointments/appointments/?' + params, { signal });
  const appointments = (bundle?.entry || []).map(entry => entry.resource)
    .filter(item => item?.resourceType === 'Appointment' && item.status === 'booked'
      && Date.parse(item.start) > Date.parse(asOf))
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
    .map(item => ({
      id: item.id,
      patientName: item.participant?.find(p => p.actor?.reference?.startsWith('Patient/'))?.actor?.display || 'Unknown patient',
      startDateTime: item.start,
      type: item.appointmentType?.coding?.[0]?.display || 'General',
    }));
  return { asOf, total: bundle?.total ?? appointments.length, appointments: appointments.slice(0, 5) };
}

export async function fetchAppointmentReminders({ user, signal }) {
  if (!ROLE_GROUPS.CLINICAL.includes(user?.role)) {
    return { asOf: new Date().toISOString(), total: 0, appointments: [] };
  }
  if (!isRustV2ApiMode()) return legacyReminders(user, signal);

  // The server owns the practitioner, facility, status and time boundary.
  const { data } = await v2Api.getUpcomingAppointments({ signal });
  const asOf = Date.parse(data?.as_of);
  if (!Number.isFinite(asOf) || !Number.isSafeInteger(data.total) || data.total < 0
      || !Array.isArray(data.appointments) || data.appointments.length !== Math.min(5, data.total)
      || data.appointments.some(row => !row?.id || !(Date.parse(row.starts_at) >= asOf))) {
    throw new Error('Invalid upcoming appointment summary');
  }
  return {
    asOf: data.as_of,
    total: data.total,
    appointments: data.appointments.map(row => ({
      id: row.id,
      patientName: row.patient_display_name,
      startDateTime: row.starts_at,
      type: row.appointment_type_name || 'General',
    })),
  };
}

// Preserve the list shape for older callers of lib/api.
export async function fetchUpcomingAppointments(options = {}) {
  const { appointments } = await fetchAppointmentReminders({ user: getAuthJSON('user'), ...options });
  return appointments.map(row => ({
    ...row, status: 'booked', startTime: new Date(row.startDateTime).toLocaleString(),
  }));
}
