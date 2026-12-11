import { parseContactDetails } from './patientContactDetailsProjection';

export function classifyContactDetailsWriteScope(path, method) {
  const match = /^\/api\/v2\/patients\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/contact-details$/i.exec(path);
  if (!match || !['GET', 'PATCH'].includes(method)) return null;
  const patientId = match[1].toLowerCase();
  const family = `api/v2/patients/${patientId}/contact-details`;
  return {
    family,
    readFamily(response) {
      try {
        parseContactDetails(response, patientId);
        return family;
      } catch {
        return 'api/v2/patient-contact-details-unverified';
      }
    },
  };
}
