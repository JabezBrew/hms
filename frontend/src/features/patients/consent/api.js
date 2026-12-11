import { v2Api, v2ApiWithResponseValidation } from '@/lib/api/v2/client';
import { assertExactWriteRecoveryReviewCurrent } from '@/lib/api/v2/writeUncertainty';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { consentGrant, consentReceipt } from './model';

const limit = 12;

export const consentKeys = {
  patient: (scope, patientId) => ['patient-consent', scope, hashQueryValue(patientId)],
};

export async function listPatientConsent(patientId, cursor, signal) {
  const { data, page } = await v2Api.getPatientConsentGrants(
    { patient_id: patientId }, { query: { limit, ...(cursor ? { cursor } : {}) }, signal },
  );
  if (!Array.isArray(data) || data.length > limit || typeof page?.has_next !== 'boolean'
    || (page.has_next && (typeof page.next_cursor !== 'string' || !page.next_cursor || page.next_cursor === cursor))) {
    throw new Error('The consent list could not be verified.');
  }
  return { rows: data.map(consentGrant), nextCursor: page.has_next ? page.next_cursor : null };
}

export async function changePatientConsent(patientId, { requestId, kind, grantId, body }, signal) {
  const api = v2ApiWithResponseValidation(({ data }) => { consentReceipt(data, { requestId, kind, grantId, body }); });
  const patient = { patient_id: patientId };
  const payload = { request_id: requestId, ...body };
  const response = kind === 'grant'
    ? await api.postPatientConsentGrant(patient, payload, { signal })
    : await api.postPatientConsentRevoke({ ...patient, grant_id: grantId }, payload, { signal });
  return response.data;
}

export async function getOriginalConsent(patientId, candidate, signal) {
  const response = await v2Api.getPatientConsentCommandReceipt(
    { patient_id: patientId, request_id: candidate.requestId }, { signal },
  );
  const receipt = consentReceipt(response?.data, { requestId: candidate.requestId });
  const assertCurrent = () => assertExactWriteRecoveryReviewCurrent(response, candidate.entryId);
  assertCurrent();
  return { receipt, assertCurrent };
}
