import { v2ApiWithResponseValidation } from '@/lib/api/v2/client';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';

export function specimenRejectionAvailable() {
  return isRustV2ApiMode();
}

export async function rejectLaboratorySpecimen(specimen, reason) {
  if (!specimenRejectionAvailable()) throw new Error('Specimen rejection is unavailable.');
  const client = v2ApiWithResponseValidation(response => {
    const saved = response?.data;
    if (saved?.id !== specimen.id || saved.status !== 'rejected'
      || saved.order_id !== specimen.order_id || saved.patient_id !== specimen.patient_id) {
      throw new Error('Specimen rejection could not be confirmed.');
    }
  });
  const response = await client.postLaboratorySpecimenReject({ id: specimen.id }, { reason });
  return response.data;
}
