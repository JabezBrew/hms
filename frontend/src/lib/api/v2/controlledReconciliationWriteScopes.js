import { currentNetworkAuthorityScope } from './networkAccessGuard';
import { getV2ClientScopeKey } from './client';
import { prepareWriteIntent } from './writeReplayPolicy';
import {
  APPROVAL_ROUTE,
  RECONCILIATION_ROUTE,
  readReconciliationReview,
  reconciliationApproval,
  validReconciliationId,
} from '@/features/inventory/reconciliation/model';

const family = 'api/v2/pharmacy/controlled-stock-reconciliations';

export function classifyControlledReconciliation(path, request) {
  if (request.method === 'POST' && path === RECONCILIATION_ROUTE) {
    return { family, primary: request.body?.basis?.latest_entry_id, retryTemplate: `POST ${RECONCILIATION_ROUTE}`, excludeRead: true };
  }
  const suffix = path.slice(RECONCILIATION_ROUTE.length + 1);
  const id = suffix.split('/')[0];
  if (!validReconciliationId(id)) return { excludeRead: true };
  const approvalPath = APPROVAL_ROUTE.replace('{id}', id);
  if (request.method === 'POST' && path === approvalPath) {
    return { family, primary: id, retryTemplate: `POST ${APPROVAL_ROUTE.replace('{id}', ':id')}`, excludeRead: true };
  }
  // Recovery bookkeeping provides the resolved route without a method.
  if ((request.method && request.method !== 'GET') || suffix !== id) return { excludeRead: true };
  let intent;
  return {
    family,
    receiptRequestId: id,
    extraReference: id,
    receiptMatches: (response, principal) => {
      try {
        const review = readReconciliationReview(response.data, id, principal?.id);
        if (review.prepared_by_user_id === principal.id) {
          intent = { path: RECONCILIATION_ROUTE, resolvedPath: RECONCILIATION_ROUTE, body: review.input };
        } else if (review.receipt) {
          intent = { path: APPROVAL_ROUTE, resolvedPath: approvalPath, body: reconciliationApproval(review, review.receipt.balance_after) };
        }
        return Boolean(intent);
      } catch {
        return false;
      }
    },
    receiptFingerprint: (_response, digest) => digest(prepareWriteIntent({ ...intent, query: {} }, 'POST').input),
  };
}

export async function controlledReconciliationRecoveryCandidate(store, original) {
  const current = () => {
    const live = store.current();
    return original.scope && original.scope === live.scope && original.activation === live.activation
      && original.context?.authority && original.context.authority === live.context?.authority
      && original.context.authority === currentNetworkAuthorityScope()
      && original.context.transport === live.context?.transport && original.context.transport === getV2ClientScopeKey();
  };
  if (!current()) return null;
  const hash = await store.digest(`family:${family}`);
  if (!current()) return null;
  const pending = store.load().entries.filter((entry) => entry.scope === original.scope && entry.family === hash);
  if (pending.length !== 1 || store.active(pending[0].id) || !validReconciliationId(pending[0].uuid)) return null;
  return { requestId: pending[0].uuid, reviewId: pending[0].id };
}
