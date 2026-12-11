import { consentReceipt, grantIntent, isConsentId } from '@/features/patients/consent/model';
import { currentNetworkAuthorityScope } from './networkAccessGuard';
import { getV2ClientScopeKey } from './session';

const base = /^\/api\/v2\/patients\/([^/]+)\/chronicle\/consents(?:\/(?:([^/]+)\/revoke|requests\/([^/]+)))?$/;
const family = 'patient-consent';
const reference = (patient) => `${family}:${patient.toLowerCase()}`;
const fingerprint = (patient, request, kind, input, digest) => digest(
  JSON.stringify([reference(patient), request, kind, input]),
);

export function classifyPatientConsentWriteScope(path, request) {
  const [, patient, grant, receipt] = base.exec(path) || [];
  if (!isConsentId(patient) || (grant && !isConsentId(grant)) || (receipt && !isConsentId(receipt))) return null;
  const common = { family, primary: reference(patient), extraReference: reference(patient) };
  if (request.method === 'POST' && !receipt) {
    const requestId = request.body?.request_id;
    return {
      ...common,
      excludeRead: true,
      replayRequestId: requestId,
      retryTemplate: `POST /api/v2/patients/:id/chronicle/consents${grant ? '/:id/revoke' : ''}`,
      intentFingerprint: (intent, digest) => fingerprint(
        patient, requestId, grant ? 'revoke' : 'grant', grant ?? grantIntent(intent.body), digest,
      ),
    };
  }
  if (request.method !== 'GET' || grant) return null;
  if (!receipt) return { ...common, excludeRead: true };
  return {
    ...common,
    receiptRequestId: receipt,
    receiptMatches(envelope) {
      try {
        consentReceipt(envelope?.data, { requestId: receipt });
        return true;
      } catch {
        return false;
      }
    },
    receiptFingerprint(envelope, digest) {
      const { kind, grant: observation } = envelope.data;
      return fingerprint(patient, receipt, kind, kind === 'grant' ? grantIntent(observation) : observation.id, digest);
    },
  };
}

export async function patientConsentRecoveryCandidate(patient, store, origin) {
  const current = () => {
    const now = store.current();
    return origin.scope && origin.context?.authority && origin.context?.transport
      && origin.activation === now.activation && origin.scope === now.scope
      && origin.context.authority === currentNetworkAuthorityScope()
      && origin.context.transport === getV2ClientScopeKey();
  };
  if (!current() || !isConsentId(patient)) return null;
  const [familyHash, patientHash] = await Promise.all([
    store.digest(`family:${family}`),
    store.digest(`reference:${reference(patient)}`),
  ]);
  if (!current()) return null;
  const candidates = store.load().entries.filter(
    (entry) => entry.scope === origin.scope && entry.family === familyHash && entry.primary_reference === patientHash,
  );
  const [candidate] = candidates;
  return candidates.length === 1 && candidate.uuid && !store.active(candidate.id)
    ? { requestId: candidate.uuid, entryId: candidate.id }
    : null;
}
