import { clinicHandoffInputDigest, originalClinicHandoffReceipt } from '@/features/triage/api/clinicHandoffReceipt';
import { validId } from '@/features/appointments/services/model';
import { currentNetworkAuthorityScope } from './networkAccessGuard';
import { getV2ClientScopeKey } from './session';

const family = 'api/v2/triage/clinic-handoffs';
const postRoute = 'POST /api/v2/triage/:id/clinic-handoff';
const pathPattern = /^\/api\/v2\/triage\/([^/]+)\/clinic-handoff(?:\/receipts\/([^/]+))?$/;
const fingerprint = (digest, triageId, requestId, inputDigest) => digest(JSON.stringify([family, triageId, requestId, inputDigest]));

export function classifyTriageHandoffWriteScope(path, method) {
  const [, source, command] = pathPattern.exec(path) ?? [];
  if (!validId(source)) return { excludeRead: true };
  const triageId = source.toLowerCase();
  if (method === 'POST' && !command) {
    return {
      family, primary: triageId, excludeRead: true, retryTemplate: postRoute,
      async intentFingerprint(request, digest) {
        const inputDigest = await clinicHandoffInputDigest(request.body);
        return inputDigest ? fingerprint(digest, triageId, request.body.client_request_id.toLowerCase(), inputDigest) : null;
      },
    };
  }
  if (!validId(command)) return { excludeRead: true };
  const requestId = command.toLowerCase();
  return {
    family,
    receiptRequestId: requestId,
    extraReference: triageId,
    receiptMatches(envelope, principal) {
      try {
        originalClinicHandoffReceipt(envelope?.data, { triageId, requestId, principal });
        return true;
      } catch {
        return false;
      }
    },
    receiptFingerprint: (envelope, digest) => fingerprint(digest, triageId, requestId, envelope.data.input_digest),
  };
}

export async function triageHandoffRecoveryCandidate(triageId, store, origin) {
  const current = () => {
    const live = store.current();
    return origin.scope && live.scope === origin.scope && live.activation === origin.activation
      && origin.context?.authority && live.context?.authority === origin.context.authority
      && currentNetworkAuthorityScope() === origin.context.authority
      && live.context?.transport === origin.context.transport && getV2ClientScopeKey() === origin.context.transport;
  };
  if (!current() || !validId(triageId)) return null;
  const [familyHash, reference] = await Promise.all([
    store.digest('family:' + family),
    store.digest('reference:' + triageId.toLowerCase()),
  ]);
  if (!current()) return null;
  const entries = store.load().entries.filter((entry) => entry.scope === origin.scope && entry.family === familyHash && entry.primary_reference === reference);
  const [entry] = entries;
  if (entries.length !== 1 || store.active(entry.id) || !validId(entry.uuid) || !entry.receipt_fingerprint) return null;
  return { requestId: entry.uuid.toLowerCase(), entryId: entry.id };
}
