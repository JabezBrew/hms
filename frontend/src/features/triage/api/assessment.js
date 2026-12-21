import { v2ApiWithResponseValidation } from '@/lib/api/v2/client';

// Each reading has an independent, non-idempotent endpoint. The transport
// needs to see a mismatched reply before it can confirm the original write.
async function recordVital({ patient_id, ...entry }) {
  const client = v2ApiWithResponseValidation(({ data }) => {
    if (!data?.id || data.patient_id !== patient_id || data.visit_id !== entry.visit_id
      || (data.encounter_id ?? null) !== (entry.encounter_id ?? null)
      || data.entry_type !== entry.entry_type || data.value !== entry.value
      || data.unit !== entry.unit || Date.parse(data.measured_at) !== Date.parse(entry.measured_at)) {
      throw new Error('The recorded vital could not be confirmed.');
    }
  });
  await client.postPatientChartEntries({ patient_id }, entry);
}

export async function recordTriageVitals(entries) {
  const results = await Promise.allSettled(entries.map(recordVital));
  return results.flatMap((result, index) =>
    result.status === 'rejected' ? [entries[index].entry_type.replaceAll('_', ' ')] : []);
}
