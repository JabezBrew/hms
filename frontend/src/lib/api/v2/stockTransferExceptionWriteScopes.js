import { validId } from '@/features/inventory/catalog/model';
import { ISOLATION_ROUTE, RETURN_RELEASE_ROUTE, readTransferExceptionReceipt } from '@/features/inventory/transfers/exceptionModel';
import { prepareWriteIntent } from './writeReplayPolicy';
import { stockTransferRecoveryCandidate } from './stockTransferWriteScopes';

const family = 'api/v2/inventory/transfer-exception-commands';
const postPath = /^\/api\/v2\/inventory\/transfers\/([^/]+)\/(isolation-commands|return-release-commands)$/;
const receiptPath = /^\/api\/v2\/inventory\/transfer-exception-commands\/([^/]+)$/;

export function classifyStockTransferExceptionWriteScope(path) {
  const command = postPath.exec(path);
  if (command && validId(command[1])) {
    return { family, primary: command[1], retryTemplate: `POST /api/v2/inventory/transfers/:id/${command[2]}`, excludeRead: true };
  }
  const requestId = receiptPath.exec(path)?.[1];
  if (!validId(requestId)) return { excludeRead: true };
  let receipt;
  return {
    family,
    receiptRequestId: requestId,
    receiptMatches: (envelope, principal) => {
      if (!validId(principal?.id)) return false;
      try { receipt = readTransferExceptionReceipt(envelope.data, requestId); return true; }
      catch { return false; }
    },
    receiptFingerprint: (_envelope, digest) => {
      const path = receipt.kind === 'isolation_recorded' ? ISOLATION_ROUTE : RETURN_RELEASE_ROUTE;
      const resolvedPath = path.replace('{id}', receipt.transfer_id);
      return digest(prepareWriteIntent({ path, resolvedPath, query: {}, body: receipt.reviewed }, 'POST').input);
    },
  };
}

export function stockTransferExceptionRecoveryCandidate(store, origin) {
  return stockTransferRecoveryCandidate(store, origin, family);
}
