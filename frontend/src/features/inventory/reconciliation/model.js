export const RECONCILIATION_ROUTE = '/api/v2/pharmacy/controlled-substances/reconciliations';
export const APPROVAL_ROUTE = `${RECONCILIATION_ROUTE}/{id}/approve`;

export const validReconciliationId = (value) => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

const quantity = (value) => Number.isSafeInteger(value) && value >= 0;
const recordedAt = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));

export function readReconciliationBasis(basis) {
  if (!validReconciliationId(basis?.latest_entry_id) || !recordedAt(basis.latest_entry_at)
    || !validReconciliationId(basis.item_id) || !validReconciliationId(basis.location_id)
    || ![basis.item_name, basis.location_name, basis.unit].every((value) => typeof value === 'string')
    || !quantity(basis.register_balance) || !quantity(basis.recorded_stock)
    || !quantity(basis.batch_count) || basis.batch_count < 1) {
    throw new Error('The stock and register balances could not be confirmed.');
  }
  return basis;
}

export function readReconciliationReview(review, id, actorId) {
  const input = review?.input;
  if (!validReconciliationId(id) || input?.client_request_id !== id
    || !validReconciliationId(review.prepared_by_user_id) || !validReconciliationId(input.witness_user_id)
    || input.witness_user_id === review.prepared_by_user_id
    || ![review.prepared_by_user_id, input.witness_user_id].includes(actorId)
    || !/^[0-9a-f]{64}$/.test(review.intent_digest)
    || !recordedAt(review.prepared_at) || !recordedAt(review.expires_at)
    || Date.parse(review.expires_at) <= Date.parse(review.prepared_at)) {
    throw new Error('The original reconciliation review could not be confirmed.');
  }
  const basis = readReconciliationBasis(input.basis);
  if (input.counted_quantity !== basis.recorded_stock || basis.recorded_stock === basis.register_balance) {
    throw new Error('The saved reconciliation quantities could not be confirmed.');
  }
  const receipt = review.receipt;
  if (receipt !== null && (!validReconciliationId(receipt?.entry_id)
    || receipt.witness_user_id !== input.witness_user_id
    || !recordedAt(receipt.approved_at) || !recordedAt(receipt.witness_passkey_verified_at)
    || Date.parse(receipt.witness_passkey_verified_at) < Date.parse(review.prepared_at)
    || Date.parse(receipt.witness_passkey_verified_at) > Date.parse(receipt.approved_at)
    || Date.parse(receipt.approved_at) > Date.parse(review.expires_at)
    || receipt.balance_after !== input.counted_quantity
    || receipt.quantity_delta !== input.counted_quantity - basis.register_balance)) {
    throw new Error('The reconciliation receipt could not be confirmed.');
  }
  return review;
}

export function reconciliationApproval(review, witnessedCount) {
  return {
    client_request_id: review.input.client_request_id,
    intent_digest: review.intent_digest,
    witnessed_count: witnessedCount,
  };
}
