// Reading a historical encounter must never retarget a draft or a new order.
// Only startup's current, unambiguous patient/encounter link can supply it.
export function chronicleWriteTarget(patientId, encounter, admission) {
  if (!patientId || !encounter?.id || encounter.patient_id !== patientId
    || encounter.status !== 'in-progress' || encounter.ended_at
    || encounter.admission_link_ambiguous) return null;

  if (!admission) return encounter.admission_id ? null : encounter;
  if (!admission.admission_id || admission.patient_id !== patientId
    || admission.encounter_id !== encounter.id || admission.discharged_at
    || encounter.admission_id !== admission.admission_id) return null;
  return encounter;
}
