import { DISPENSING_ISSUE_PATH, isIssueId, requireOriginalDispensingIssue } from '@/features/pharmacy/api/dispensingIssue';
import { getV2ClientScopeKey } from './client';
import { currentNetworkAuthorityScope } from './networkAccessGuard';
import { prepareWriteIntent } from './writeReplayPolicy';

const family = 'api/v2/pharmacy/dispensing-issues';

export function classifyPharmacyIssueWriteScope(path, request) {
  const fulfillmentId = /^\/api\/v2\/pharmacy\/dispensing-queue\/([^/]+)\/dispense$/.exec(path)?.[1];
  if (request.method === 'POST' && isIssueId(fulfillmentId) && Object.hasOwn(request.body ?? {}, 'client_request_id')) {
    // Keep current queue reads and legacy unkeyed issues out of this family.
    return { family, primary: fulfillmentId, retryTemplate: 'POST /api/v2/pharmacy/dispensing-queue/:id/dispense' };
  }
  const requestId = /^\/api\/v2\/pharmacy\/dispensing-issue-requests\/([^/]+)$/.exec(path)?.[1];
  if (!isIssueId(requestId)) return { excludeRead: true };
  let original;
  return {
    family,
    receiptRequestId: requestId,
    receiptMatches: (envelope, principal) => {
      try { original = requireOriginalDispensingIssue(envelope?.data, requestId, principal?.id); return true; }
      catch { return false; }
    },
    receiptFingerprint: (_envelope, digest) => {
      const { fulfillment_id, ...body } = original.reviewed_input;
      const resolvedPath = DISPENSING_ISSUE_PATH.replace('{id}', fulfillment_id);
      const intent = prepareWriteIntent({ path: DISPENSING_ISSUE_PATH, resolvedPath, query: {}, body }, 'POST');
      if (!intent.replayable) throw new Error('The original issue review could not be reconstructed.');
      return digest(intent.input);
    },
  };
}

export async function pharmacyIssueRecoveryCandidate(store, origin) {
  const current = () => {
    const live = store.current();
    return origin.scope && origin.scope === live.scope && origin.activation === live.activation
      && origin.context?.authority && origin.context.authority === live.context?.authority
      && origin.context.authority === currentNetworkAuthorityScope()
      && origin.context.transport === live.context?.transport && origin.context.transport === getV2ClientScopeKey();
  };
  if (!current()) return null;
  const familyHash = await store.digest(`family:${family}`);
  if (!current()) return null;
  const candidates = store.load().entries.filter(entry => entry.scope === origin.scope && entry.family === familyHash);
  if (candidates.length !== 1 || store.active(candidates[0].id) || !isIssueId(candidates[0].uuid)) return null;
  return { requestId: candidates[0].uuid, reviewId: candidates[0].id };
}
