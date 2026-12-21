import { v2ApiWithResponseValidation } from '@/lib/api/v2/client';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A partial or mismatched receipt cannot confirm an atomic round. Validate
// before the transport marks the write successful, irrespective of row order.
export async function recordTriageVitals(entries) {
  if (!entries.length) return [];
  const { patient_id, visit_id, encounter_id, measured_at } = entries[0];
  const readings = entries.map(({ entry_type, value, unit }) => ({ entry_type, value, unit }));
  const unconfirmed = () => readings.map(item => item.entry_type.replaceAll('_', ' '));
  if (entries.some(row => row.patient_id !== patient_id || row.visit_id !== visit_id
    || row.encounter_id !== encounter_id || row.measured_at !== measured_at)) return unconfirmed();

  const client = v2ApiWithResponseValidation(({ data }) => {
    const roundId = data?.[0]?.observation_round_id;
    if (!Array.isArray(data) || data.length !== readings.length || !uuid.test(roundId)
      || new Set(data.map(row => row.id)).size !== readings.length
      || new Set(data.map(row => row.entry_type)).size !== readings.length
      || data.some(row => !uuid.test(row.id) || row.observation_round_id !== roundId
        || row.patient_id !== patient_id || row.visit_id !== visit_id
        || (row.encounter_id ?? null) !== (encounter_id ?? null)
        || Date.parse(row.measured_at) !== Date.parse(measured_at)
        || !readings.some(item => item.entry_type === row.entry_type
          && item.value === row.value && item.unit === row.unit))) {
      throw new Error('The recorded observation round could not be confirmed.');
    }
  });
  try {
    await client.postPatientObservationRound({ patient_id }, { visit_id, encounter_id, measured_at, readings });
    return [];
  } catch {
    return unconfirmed();
  }
}
