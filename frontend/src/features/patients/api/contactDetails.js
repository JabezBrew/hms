import { v2ApiWithResponseValidation } from '@/lib/api/v2/client';
import { parseContactDetails, patientContactFieldNames } from '@/lib/api/v2/patientContactDetailsProjection';
import { markWriteResponseUncertain } from '@/lib/api/v2/writeUncertainty';

export function contactDetailsPatch(record, draft) {
  const changes = {};
  for (const name of patientContactFieldNames) {
    const previous = record[name];
    const entered = draft[name];
    if (entered === undefined || entered === (previous ?? '')) continue;
    const next = entered.trim() || null;
    if (next !== previous) changes[name] = next;
  }
  return Object.keys(changes).length ? { expected_version: record.version, ...changes } : null;
}

export function contactValidationFields(error) {
  const details = error?.data?.error?.details;
  if (error?.status !== 400 || error.data?.error?.code !== 'invalid_request' || !details) return [];
  return patientContactFieldNames.filter(name => Array.isArray(details[name]) && details[name].length > 0);
}

const generatedContactApi = v2ApiWithResponseValidation(parseContactDetails);

export const patientContactApi = {
  async get(id, { signal }) {
    return parseContactDetails(await generatedContactApi.getPatientContactDetails({ id }, { signal }), id);
  },
  async update(id, body, { signal }) {
    const response = await generatedContactApi.patchPatientContactDetails({ id }, body, { signal });
    try {
      return parseContactDetails(response, id);
    } catch (error) {
      markWriteResponseUncertain(response);
      throw error;
    }
  },
};
