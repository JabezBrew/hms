import { v2Api } from '@/lib/api/v2/client';
import { userHasCapability } from '@/shared/lib/access';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { createKeyFactory } from '@/shared/lib/queryKeys';

const keys = createKeyFactory('dispensing-safety');
const opaqueId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export function canReadDispensing(user, discharge = false) {
  const { features, patient_visibility: visibility } = user?.accessContext || {};
  return Array.isArray(features) && features.includes('pharmacy')
    && (!discharge || (features.includes('patients') && features.includes('admissions')))
    && userHasCapability(user, 'pharmacy.dispense') && userHasCapability(user, 'patient.demographics.view')
    && Array.isArray(visibility) && visibility.includes('demographics')
    && (visibility.includes('prescription') || visibility.includes('full_clinical'));
}

export function hasSafetyTarget({ patient_id, prescription_id }) {
  return opaqueId.test(patient_id) && opaqueId.test(prescription_id);
}

export function dispensingSafetyKey(scope, { patient_id, prescription_id }) {
  return keys.detail([scope, hashQueryValue(patient_id), hashQueryValue(prescription_id)]);
}

const nonempty = value => typeof value === 'string' && Boolean(value.trim());
const optionalText = value => value == null || typeof value === 'string';

export async function getDispensingSafety(order, signal) {
  if (!hasSafetyTarget(order)) throw new Error('Invalid dispensing selection.');
  const { patient_id, prescription_id } = order;
  const { data } = await v2Api.getPatientPharmacyClinicalContext({ patient_id }, { query: { prescription_id }, signal });
  const allergies = data?.active_allergies;
  const medications = data?.order_relevant_medications;
  if (data?.patient_id !== patient_id || data.prescription_id !== prescription_id
    || !nonempty(data.patient_code) || (order.patient_code && order.patient_code !== data.patient_code)
    || ![data.date_of_birth, data.sex, data.ward_name, data.bed_label, data.prescriber_name, data.instructions].every(optionalText)
    || !Array.isArray(allergies) || !allergies.every(item => nonempty(item?.id) && nonempty(item.substance)
      && optionalText(item.reaction) && optionalText(item.severity))
    || !Array.isArray(medications) || !medications.every(item => nonempty(item?.id) && nonempty(item.medication_name)
      && ['active', 'on_hold'].includes(item.status) && [item.dose, item.route, item.frequency].every(optionalText))
    || typeof data.allergies_truncated !== 'boolean' || typeof data.medications_truncated !== 'boolean') {
    throw new Error('The selected dispensing context could not be verified.');
  }

  // Only retain the safety projection. Never cache unrelated chart fields from an older server.
  return {
    mrn: data.patient_code,
    dob: data.date_of_birth,
    sex: data.sex,
    ward: data.ward_name,
    bed: data.bed_label,
    weight: Number.isFinite(data.weight_kg) && data.weight_kg > 0 ? data.weight_kg : null,
    weighedAt: typeof data.weight_recorded_at === 'string' ? data.weight_recorded_at : null,
    prescriber: data.prescriber_name,
    instructions: data.instructions,
    allergies: allergies.map(({ id, substance, reaction, severity }) => ({ id, substance, reaction, severity })),
    medications: medications.map(({ id, medication_name, dose, route, frequency, status }) => ({ id, medication_name, dose, route, frequency, status })),
    moreAllergies: data.allergies_truncated,
    moreMedications: data.medications_truncated,
  };
}
