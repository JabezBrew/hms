import { v2Request, v2RequestWithDispatchObserver } from '@/lib/api/v2/client';
import { assertExactWriteRecoveryReviewCurrent } from '@/lib/api/v2/writeUncertainty';
import { settlementCommands, settlementReceipt, settlementReview } from '../nhisSettlementContract';

async function client(current, validateResponse, onDispatch) {
  const { createGeneratedClient } = await import('@/lib/api/v2/generated/client');
  return createGeneratedClient((request) => {
    current();
    const config = { ...request, validateResponse, skipAuthRefresh: true };
    return onDispatch ? v2RequestWithDispatchObserver(config, onDispatch) : v2Request(config);
  });
}

export const nhisSettlementApi = {
  async review(batchId, current, signal) {
    const api = await client(current);
    const response = await api.getNhisBatchSettlementReview({ id: batchId }, { signal });
    return settlementReview(response?.data, batchId);
  },
  async record(kind, batchId, input, actorId, { current, onDispatch, signal }) {
    const context = { actorId, batchId, requestId: input.client_request_id, input };
    const api = await client(current, (response) => {
      current();
      settlementReceipt(kind, response?.data, context);
    }, onDispatch);
    const call = api[settlementCommands[kind].operation];
    const response = kind === 'submission'
      ? await call({ id: batchId }, input, { signal })
      : await call(input, { signal });
    return { receipt: settlementReceipt(kind, response?.data, context), response };
  },
  async recover({ kind, requestId, entryId }, actorId, current, signal) {
    const api = await client(current);
    const call = api[settlementCommands[kind].receiptOperation];
    const path = kind === 'submission' ? { request_id: requestId } : { id: requestId };
    const response = await call(path, { signal });
    const receipt = settlementReceipt(kind, response?.data, { requestId, actorId });
    assertExactWriteRecoveryReviewCurrent(response, entryId);
    return receipt;
  },
};
