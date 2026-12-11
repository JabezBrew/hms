import { settlementCommands, settlementId, settlementReceipt } from '@/features/billing/nhisSettlementContract';
import { getV2ClientScopeKey } from './client';
import { currentNetworkAuthorityScope } from './networkAccessGuard';
import { prepareWriteIntent } from './writeReplayPolicy';

export function classifyNhisSettlementScope(path, method) {
  const submission = /^\/api\/v2\/nhis\/batches\/([^/]+)\/record-submission$/.exec(path);
  if (method === 'POST' && submission && settlementId(submission[1])) {
    return { family: settlementCommands.submission.family, retryTemplate: 'POST /api/v2/nhis/batches/:id/record-submission', excludeRead: true };
  }
  if (method === 'POST' && path === '/api/v2/nhis/remittance-imports') {
    return { family: settlementCommands.remittance.family, retryTemplate: 'POST /api/v2/nhis/remittance-imports', excludeRead: true };
  }

  const submissionReceipt = /^\/api\/v2\/nhis\/submission-receipts\/([^/]+)$/.exec(path);
  const remittanceReceipt = /^\/api\/v2\/nhis\/remittance-imports\/([^/]+)\/receipt$/.exec(path);
  const requestId = submissionReceipt?.[1] ?? remittanceReceipt?.[1];
  if (method !== 'GET' || !settlementId(requestId)) return { excludeRead: true };
  const kind = submissionReceipt ? 'submission' : 'remittance';
  const command = settlementCommands[kind];
  let validated;
  return {
    family: command.family,
    receiptRequestId: requestId,
    receiptMatches(envelope, principal) {
      try {
        validated = settlementReceipt(kind, envelope?.data, { requestId, actorId: principal?.id });
        return true;
      } catch {
        return false;
      }
    },
    async receiptFingerprint(_envelope, digest) {
      const resolvedPath = command.path(validated.result.batch_id);
      const intent = prepareWriteIntent({ path: resolvedPath, resolvedPath, query: {}, body: validated.reviewed_input }, 'POST');
      if (!intent.replayable) throw new Error('The original settlement intent could not be confirmed.');
      return digest(intent.input);
    },
  };
}

export async function nhisSettlementRecoveryCandidate(store, origin) {
  const current = () => {
    const now = store.current();
    return origin.scope && now.scope === origin.scope && now.activation === origin.activation
      && now.context?.authority === origin.context?.authority && now.context?.transport === origin.context?.transport
      && origin.context?.authority === currentNetworkAuthorityScope() && origin.context?.transport === getV2ClientScopeKey();
  };
  if (!current()) return null;
  const hashes = await Promise.all(Object.entries(settlementCommands).map(async ([kind, command]) => [await store.digest(`family:${command.family}`), kind]));
  if (!current()) return null;
  const kinds = new Map(hashes);
  const entries = store.load().entries.filter((entry) => entry.scope === origin.scope);
  if (entries.some((entry) => store.active(entry.id))) return null;
  const candidates = entries.filter((entry) => kinds.has(entry.family) && settlementId(entry.uuid));
  return candidates.length === 1
    ? { requestId: candidates[0].uuid, entryId: candidates[0].id, kind: kinds.get(candidates[0].family) }
    : null;
}
