import { v2ApiWithResponseValidation } from '@/lib/api/v2/client';
import { physicalStockBasis, savedStockPolicy } from '../prescribing/scheduledStockPolicy';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const DISPENSING_ISSUE_PATH = '/api/v2/pharmacy/dispensing-queue/{id}/dispense';
export const isIssueId = (value) => typeof value === 'string' && UUID.test(value);
const MAX_ISSUE_LOTS = 100;
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const nonnegative = (value) => Number.isSafeInteger(value) && value >= 0;

function validExpiry(value) {
  if (value === null) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function validIssueLots(lots, expectedQuantity) {
  if (!Array.isArray(lots) || !lots.length || lots.length > MAX_ISSUE_LOTS) return false;
  const batches = new Set();
  const movements = new Set();
  let total = 0;
  for (const lot of lots) {
    if (!UUID.test(lot?.batch_id) || !UUID.test(lot.stock_movement_id)
      || typeof lot.batch_number !== 'string' || !lot.batch_number.trim()
      || !validExpiry(lot.expires_on) || !positive(lot.quantity) || !nonnegative(lot.balance_after)) return false;
    const batch = lot.batch_id.toLowerCase();
    const movement = lot.stock_movement_id.toLowerCase();
    if (batches.has(batch) || movements.has(movement)) return false;
    batches.add(batch);
    movements.add(movement);
    total += lot.quantity;
    if (!Number.isSafeInteger(total) || total > expectedQuantity) return false;
  }
  return total === expectedQuantity;
}

function validIssueEvidence(data, receipt, body) {
  const stockQuantity = body.quantity * body.reviewed_stock_policy.stock_units_per_dose;
  return positive(stockQuantity) && data?.dispensed_dose_count === body.quantity
    && data.issued_stock_quantity === stockQuantity && data.issued_stock_unit === body.reviewed_stock_policy.stock_unit
    && nonnegative(data.remaining_dose_count) && receipt?.client_request_id === body.client_request_id
    && receipt.location_id === body.location_id && isIssueId(receipt.issue_id)
    && Number.isFinite(Date.parse(receipt.recorded_at)) && typeof receipt.replayed === 'boolean'
    && validIssueLots(receipt.lots, stockQuantity);
}

function requireReviewedReceipt(response, fulfillmentId, body) {
  const data = response?.data;
  const fulfillment = data?.fulfillment;
  const receipt = data?.issue_receipt;
  const expected = body.reviewed_stock_policy;
  const saved = physicalStockBasis(fulfillment);
  if (fulfillment?.id !== fulfillmentId || fulfillment.inventory_item_id !== body.item_id
    || saved?.stock_unit !== expected.stock_unit || saved.stock_units_per_dose !== expected.stock_units_per_dose
    || !positive(fulfillment.requested_dose_count) || !positive(fulfillment.dispensed_dose_count)
    || fulfillment.dispensed_dose_count < body.quantity
    || fulfillment.requested_dose_count - fulfillment.dispensed_dose_count !== data.remaining_dose_count
    || !validIssueEvidence(data, receipt, body)) {
    throw new Error('The reviewed pharmacy stock issue could not be confirmed.');
  }
}

export function requireOriginalDispensingIssue(data, requestId, actorId) {
  const input = data?.reviewed_input;
  const policy = savedStockPolicy(input?.reviewed_stock_policy);
  if (!isIssueId(requestId) || !isIssueId(actorId) || data?.recorded_by_user_id !== actorId
    || !isIssueId(input?.fulfillment_id) || !isIssueId(input.item_id) || !isIssueId(input.location_id)
    || input.client_request_id !== requestId || !positive(input.quantity) || !policy
    || Object.keys(input).length !== 6 || Object.keys(policy).length !== 2
    || data.receipt?.replayed !== false || !validIssueEvidence(data, data.receipt, input)) {
    throw new Error('The original pharmacy stock issue could not be confirmed.');
  }
  return data;
}

export async function readOriginalDispensingIssue(requestId, actorId, signal) {
  const validateResponse = (response) => requireOriginalDispensingIssue(response?.data, requestId, actorId);
  const response = await v2ApiWithResponseValidation(validateResponse).getPharmacyDispensingIssueReceipt(
    { client_request_id: requestId }, { signal },
  );
  return { response, receipt: validateResponse(response) };
}

export async function writeReviewedDispensingIssue({ fulfillmentId, itemId, locationId, quantity, stockPolicy, clientRequestId, signal }) {
  const policy = savedStockPolicy(stockPolicy);
  if (!fulfillmentId || !itemId || !locationId || !UUID.test(clientRequestId) || !positive(quantity)
      || !policy || !positive(quantity * policy.stock_units_per_dose)) {
    throw new Error('Review the item, location, and whole stock quantity before dispensing.');
  }
  const body = {
    item_id: itemId,
    location_id: locationId,
    quantity,
    client_request_id: clientRequestId,
    reviewed_stock_policy: { stock_unit: policy.stock_unit, stock_units_per_dose: policy.stock_units_per_dose },
  };
  const verify = (response) => requireReviewedReceipt(response, fulfillmentId, body);
  try {
    return await v2ApiWithResponseValidation(verify).postPharmacyDispensingQueueDispense({ id: fulfillmentId }, body, { signal });
  } catch (error) {
    const code = error?.data?.error?.code;
    if (error?.status >= 400 && error.status < 500 && code !== 'pharmacy_dispense_unconfirmed') throw error;
    const uncertain = new Error('Supply may have been recorded. Retry the unchanged reviewed issue to check its original result.');
    uncertain.name = 'PharmacyDispenseUnconfirmedError';
    throw uncertain;
  }
}
