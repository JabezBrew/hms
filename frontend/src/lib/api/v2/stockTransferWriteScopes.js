import { currentNetworkAuthorityScope } from './networkAccessGuard';
import { getV2ClientScopeKey } from './client';
import { prepareWriteIntent } from './writeReplayPolicy';
import { validId } from '@/features/inventory/catalog/model';
import { readTransferCommandReceipt, transferCommandBody, TRANSFER_COMMAND_ROUTE } from '@/features/inventory/transfers/commandModel';

const family = 'api/v2/inventory/transfer-commands';
const postPath = /^\/api\/v2\/inventory\/transfers\/([^/]+)\/commands$/;
const receiptPath = /^\/api\/v2\/inventory\/transfer-commands\/([^/]+)$/;

export function classifyStockTransferWriteScope(path) {
  const command = postPath.exec(path);
  if (command && validId(command[1])) return { family, primary: command[1], retryTemplate: 'POST /api/v2/inventory/transfers/:id/commands', excludeRead: true };
  const requestId = receiptPath.exec(path)?.[1];
  if (!validId(requestId)) return { excludeRead: true };
  let receipt;
  return {
    family,
    receiptRequestId: requestId,
    receiptMatches: (envelope, principal) => {
      if (!validId(principal?.id)) return false;
      try { receipt = readTransferCommandReceipt(envelope.data, requestId); return true; }
      catch { return false; }
    },
    receiptFingerprint: (_envelope, digest) => {
      const path = TRANSFER_COMMAND_ROUTE.replace('{id}', receipt.transfer_id);
      const body = transferCommandBody(receipt.client_request_id, receipt.action, receipt.expected_status);
      return digest(prepareWriteIntent({ path: TRANSFER_COMMAND_ROUTE, resolvedPath: path, query: {}, body }, 'POST').input);
    },
  };
}

export async function stockTransferRecoveryCandidate(store, origin, commandFamily = family) {
  const current = () => {
    const live = store.current();
    return origin.scope && origin.scope === live.scope && origin.activation === live.activation
      && origin.context?.authority && origin.context.authority === live.context?.authority
      && origin.context.authority === currentNetworkAuthorityScope()
      && origin.context.transport === live.context?.transport && origin.context.transport === getV2ClientScopeKey();
  };
  if (!current()) return null;
  const hash = await store.digest(`family:${commandFamily}`);
  if (!current()) return null;
  const candidates = store.load().entries.filter(entry => entry.scope === origin.scope && entry.family === hash);
  if (candidates.length !== 1 || store.active(candidates[0].id) || !validId(candidates[0].uuid)) return null;
  return { requestId: candidates[0].uuid, reviewId: candidates[0].id };
}
