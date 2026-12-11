export const ids = Array.from({ length: 8 }, (_, index) => `27272727-2727-4272-8272-${String(index + 1).padStart(12, '0')}`);
export const [patientId, roundId, historicalAdmissionId, selectedAdmissionId, actorId, facilityId] = ids;
export const narrative = 'Synthetic saved narrative from historical admission A.';
export const instant = '2026-11-03T08:30:00.123456Z';
export const historicalRound = (changes = {}) => ({
  id: roundId, patient_id: patientId, admission_case_id: historicalAdmissionId,
  status: 'committed', version: 2, rendered_note: narrative,
  note_sections: { interval_history: 'Synthetic historical events', examination: null, assessment: 'Synthetic historical assessment', plan: '', clinical_readiness_blockers: ['Synthetic recorded readiness note'] },
  permissions: { can_view: true, read_only: true, can_edit_draft: false, can_commit: false, can_add_prescription: false, can_order_labs: false, can_create_nursing_task: false, can_request_discharge: false },
  signed_at: instant, signed_by_user_id: actorId, created_at: instant, updated_at: instant,
  actions: [], artifacts: [], action_counts: {}, review_rail: {}, ...changes,
});
export const patient = { id: patientId, name: 'Synthetic history patient', code: 'SYNTHETIC-HISTORY', admissionId: selectedAdmissionId };
export const entry = { id: roundId, entry_type: 'ward_round', type: 'ward_round', title: 'Ward Round', timestamp: instant, data: { status: 'committed', version: 2, action_counts: {}, created_artifacts: [] } };
export const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
