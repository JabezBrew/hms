import { v2Api, v2ApiWithResponseValidation } from '@/lib/api/v2/client';

function validResult(row, sessionId) {
  return row?.cash_session_id === sessionId
    && typeof row.id === 'string'
    && typeof row.recorded_by_user_id === 'string'
    && Number.isFinite(Date.parse(row.recorded_at))
    && (row.direction === 'in' || row.direction === 'out')
    && Number.isSafeInteger(row.amount_minor) && row.amount_minor > 0
    && /^[A-Z]{3}$/.test(row.currency)
    && (row.reference === null || typeof row.reference === 'string')
    && (row.notes === null || typeof row.notes === 'string');
}

function exactReceipt(envelope, sessionId, requestId, actorId, request) {
  const receipt = envelope?.data;
  const item = receipt?.result;
  if (receipt?.client_request_id !== requestId || receipt.recorded_by_user_id !== actorId
      || !validResult(item, sessionId) || item.recorded_by_user_id !== actorId
      || receipt.reviewed_input?.client_request_id !== requestId
      || !['movement_type', 'direction', 'amount_minor', 'currency', 'reference', 'notes']
        .every((field) => item[field] === receipt.reviewed_input[field] && (!request || item[field] === request[field]))) {
    throw new Error('The original movement could not be confirmed.');
  }
  return receipt;
}

export const cashMovementApi = {
  async list(sessionId, { cursor, signal } = {}) {
    const envelope = await v2Api.getBillingCashSessionMovements({ id: sessionId }, {
      query: { limit: 20, ...(cursor ? { cursor } : {}) },
      signal,
    });
    if (!Array.isArray(envelope?.data) || !envelope.data.every((row) => validResult(row, sessionId))) {
      throw new Error('The cash movement ledger could not be confirmed.');
    }
    return envelope;
  },
  async record(sessionId, actorId, request) {
    const operation = v2ApiWithResponseValidation((result) => exactReceipt(
      result, sessionId, request.client_request_id, actorId, request,
    ));
    return (await operation.postBillingCashSessionMovement({ id: sessionId }, request)).data;
  },
  async ownReceipt(sessionId, actorId, requestId, { signal } = {}) {
    const envelope = await v2Api.getBillingCashMovementReceipt({ id: sessionId, request_id: requestId }, { signal });
    return exactReceipt(envelope, sessionId, requestId, actorId);
  },
};
