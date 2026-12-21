import { v2Api } from '@/lib/api/v2/client';
import { patientsApi } from './index';

export async function loadVisits(id, billing, signal) {
  const contexts = await patientsApi.getCurrentContexts(id, { signal });
  if (contexts?.patient_id?.toLowerCase() !== id.toLowerCase()) throw new Error('Unconfirmed patient context');
  // Discard acuity, triage identifiers and any additional order details before caching.
  return [
    ...contexts.inpatient.map(row => ({
      key: row.admission_case_id,
      label: 'Admission',
      time: row.admitted_at,
      location: billing ? null : [row.ward_name, row.bed_label].filter(Boolean).join(' · '),
      status: billing ? null : row.status,
    })),
    ...[...contexts.outpatient, ...contexts.emergency].map(row => ({
      key: row.visit_id,
      label: 'Check-in',
      time: row.checked_in_at,
      location: billing ? null : row.clinic_name,
      status: billing ? null : row.status,
    })),
  ];
}

export async function scheduledAppointments(id, code, signal) {
  // Search is POST-only. A code can also match an unrelated name or appointment
  // type, so retain only rows bound to this exact patient before caching.
  const { data, page } = await v2Api.postAppointmentsSearch(
    { search: code, status: 'scheduled', limit: 5 }, { signal },
  );
  if (!Array.isArray(data)) throw new Error('Unconfirmed schedule');
  return {
    rows: data.filter(row => row.patient_id?.toLowerCase() === id.toLowerCase() && row.status === 'scheduled')
      .map(({ id, starts_at }) => ({ id, starts_at })),
    more: page?.has_next === true,
  };
}
