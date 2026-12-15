export const CHRONICLE_TYPE_MAPPING = {
  all: 'all',
  progress_note: 'notes',
  vitals: 'vitals',
  medication: 'prescriptions',
  lab_result: 'labs',
  problem: 'problems',
  allergy: 'allergies',
  ward_round: 'ward_round',
};

export function timelineParams(filter, search, encounterId, fullClinical) {
  return {
    type: CHRONICLE_TYPE_MAPPING[filter] || 'all',
    search,
    limit: 20,
    // Cache partition only. The server decides visibility independently.
    fullClinical: fullClinical === true,
    encounterId: encounterId || undefined,
  };
}
