import { v2Api, v2ApiWithResponseValidation } from '@/lib/api/v2/client';
import {
  APPROVAL_ROUTE,
  RECONCILIATION_ROUTE,
  readReconciliationBasis,
  readReconciliationReview,
  reconciliationApproval,
} from './model';

export async function requireReconciliationOperations() {
  const { operations } = await import('@/lib/api/v2/generated/client');
  if (operations.postControlledStockReconciliation?.path !== RECONCILIATION_ROUTE
    || operations.postControlledStockReconciliationApproval?.path !== APPROVAL_ROUTE
    || operations.getControlledStockReconciliation?.path !== `${RECONCILIATION_ROUTE}/{id}`
    || operations.getControlledStockReconciliationBasis?.path
      !== '/api/v2/pharmacy/controlled-substances/register/{id}/reconciliation-basis') {
    throw new Error('Controlled-stock reconciliation is unavailable.');
  }
}

export async function loadReconciliationBasis(register, signal) {
  const response = await v2Api.getControlledStockReconciliationBasis({ id: register.id }, { signal });
  return assertRegisterScope(readReconciliationBasis(response.data), register);
}

function assertRegisterScope(basis, register) {
  if (basis.item_id !== register.item_id || basis.location_id !== register.location_id) {
    throw new Error('The saved reconciliation does not belong to this register.');
  }
  return basis;
}

export async function loadReconciliationReview(id, actorId, signal) {
  const response = await v2Api.getControlledStockReconciliation({ id }, { signal });
  const review = readReconciliationReview(response.data, id, actorId);
  return { response, review };
}

export async function prepareReconciliation(body, actorId, signal) {
  const validate = (response) => {
    const review = readReconciliationReview(response.data, body.client_request_id, actorId);
    if (review.prepared_by_user_id !== actorId || review.input.witness_user_id !== body.witness_user_id
      || review.input.counted_quantity !== body.counted_quantity
      || Object.entries(body.basis).some(([key, value]) => review.input.basis[key] !== value)) {
      throw new Error('The saved reconciliation did not match the reviewed quantities.');
    }
    return review;
  };
  const response = await v2ApiWithResponseValidation(validate)
    .postControlledStockReconciliation(body, { signal });
  return validate(response);
}

export async function approveReconciliation(review, counted, actorId, signal) {
  const id = review.input.client_request_id;
  const body = reconciliationApproval(review, counted);
  const validate = (response) => {
    const result = readReconciliationReview(response.data, id, actorId);
    if (!result.receipt || result.intent_digest !== body.intent_digest
      || result.receipt.witness_user_id !== actorId || result.receipt.balance_after !== counted) {
      throw new Error('The original approval receipt could not be confirmed.');
    }
    return result;
  };
  const response = await v2ApiWithResponseValidation(validate)
    .postControlledStockReconciliationApproval({ id }, body, { signal });
  return validate(response);
}
