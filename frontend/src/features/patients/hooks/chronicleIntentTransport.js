import { patientsApi } from '@/features/patients/api';
import { getWriteUncertaintySnapshot } from '@/lib/api/v2/writeUncertainty';
import { patientKeys } from '../patientKeys';

// Both paths use the exact authorized transport key and adapter. The mounted
// observer appends its private read lease, which intent can never mint.
export function chronicleTransport(id, params, scope) {
  return {
    queryKey: [...patientKeys.chronicleStartup(id, params), { request_scope: scope }],
    queryFn: ({ signal }) => patientsApi.getPatientChronicleStartup(id, params, { signal }),
  };
}

export function chronicleIntentOptions(id, scope) {
  const review = getWriteUncertaintySnapshot();
  if (review.unavailable || review.entries.length) return null;
  const { queryKey, queryFn } = chronicleTransport(id, {}, scope);
  return {
    queryKey,
    gcTime: 30_000,
    queryFn: async ({ client, signal }) => {
      // If a destination mounted during the dwell, leave its work alone.
      if (client.getQueryCache().find({ queryKey, exact: false, type: 'active' })) return false;
      await queryFn({ signal });
      // Keep only a short-lived deduplication flag. A protected conditional
      // GET can reuse the wire body only after fresh server authorization.
      return true;
    },
  };
}
