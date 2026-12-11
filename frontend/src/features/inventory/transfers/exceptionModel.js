import { exact, same, validId, validReviewedDate, validTimestamp } from '../catalog/model';

export const EXCEPTION_REVIEW_ROUTE = '/api/v2/inventory/transfers/{id}/exception-review';
export const ISOLATION_ROUTE = '/api/v2/inventory/transfers/{id}/isolation-commands';
export const RETURN_RELEASE_ROUTE = '/api/v2/inventory/transfers/{id}/return-release-commands';
export const EXCEPTION_RECEIPT_ROUTE = '/api/v2/inventory/transfer-exception-commands/{client_request_id}';

export const exceptionReasons = new Map([
  ['expired_in_transit', 'Expired in transit'],
  ['quantity_discrepancy', 'Quantity discrepancy'],
  ['condition_unverified', 'Condition unverified'],
]);

export const isolationCounts = Object.freeze({
  isolated_at_source: 'Physically isolated at source',
  isolated_at_destination: 'Physically isolated at destination',
  unlocated: 'Unlocated',
});
const countKeys = Object.keys(isolationCounts);
const identityKeys = ['allocation_no', 'source_batch_id'];
const lotKeys = [...identityKeys, 'batch_number', 'expires_on', 'dispatched', ...countKeys, 'source_return_released'];
const reviewKeys = ['transfer_id', 'item_id', 'from_location_id', 'to_location_id', 'requested_unit', 'reason', 'recorded_by_current_actor', 'lots'];
const commonBodyKeys = ['client_request_id', 'expected_unit', 'lines'];
const amount = value => Number.isSafeInteger(value) && value >= 0;
const validIdentity = lot => Number.isInteger(lot.allocation_no) && lot.allocation_no >= 1 && lot.allocation_no <= 500 && validId(lot.source_batch_id);
const sum = values => values.reduce((total, value) => total + BigInt(value), 0n);
const ordered = rows => rows.every((row, index) => index === 0 || rows[index - 1].allocation_no < row.allocation_no);
const bounded = rows => Array.isArray(rows) && rows.length > 0 && rows.length <= 500;
const parsed = value => typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : NaN;
const ensure = condition => { if (!condition) throw new Error('The current transfer evidence could not be confirmed.'); };

function validLot(lot, closed) {
  if (!exact(lot, lotKeys) || !validIdentity(lot) || typeof lot.batch_number !== 'string'
    || (lot.expires_on !== null && !validReviewedDate(lot.expires_on))
    || !amount(lot.dispatched) || lot.dispatched === 0 || typeof lot.source_return_released !== 'boolean') return false;
  const counts = countKeys.map(key => lot[key]);
  if (!closed) return counts.every(value => value === null) && !lot.source_return_released;
  return counts.every(amount) && sum(counts) === BigInt(lot.dispatched)
    && (!lot.source_return_released || lot.isolated_at_source > 0);
}

export function readTransferException(value, row) {
  ensure(exact(value, reviewKeys) && [value.transfer_id, value.item_id, value.from_location_id, value.to_location_id].every(validId)
    && value.from_location_id !== value.to_location_id && value.transfer_id === row.id && value.item_id === row.item_id
    && value.from_location_id === row.from_location_id && value.to_location_id === row.to_location_id
    && typeof row.requested_unit === 'string' && value.requested_unit === row.requested_unit && amount(row.quantity)
    && typeof value.recorded_by_current_actor === 'boolean');
  const closed = value.reason !== null;
  ensure(closed ? row.status === 'exception_closed' && exceptionReasons.has(value.reason)
    : row.status === 'in_transit' && !value.recorded_by_current_actor);
  ensure(bounded(value.lots) && value.lots.every(lot => validLot(lot, closed))
    && ordered(value.lots) && sum(value.lots.map(lot => lot.dispatched)) === BigInt(row.quantity));
  return structuredClone(value);
}

export function countsForLot(lot, draft) {
  const values = countKeys.map(key => parsed(draft?.[key]));
  return values.every(amount) && sum(values) === BigInt(lot.dispatched)
    ? Object.fromEntries(countKeys.map((key, index) => [key, values[index]])) : null;
}

export function prepareIsolation(review, reason, drafts, key) {
  ensure(review.reason === null && exceptionReasons.has(reason) && validId(key));
  const lines = review.lots.map(lot => {
    const counts = countsForLot(lot, drafts[lot.allocation_no]);
    ensure(counts);
    return { allocation_no: lot.allocation_no, source_batch_id: lot.source_batch_id, ...counts };
  });
  return { client_request_id: key, expected_unit: review.requested_unit, reason, lines };
}

export function eligibleSourceReturn(lot, review, date) {
  if (review.reason !== 'quantity_discrepancy' || review.recorded_by_current_actor || lot.source_return_released
    || !lot.isolated_at_source || !date || !lot.expires_on) return false;
  if (lot.expires_on.startsWith('+')) return true;
  return !lot.expires_on.startsWith('-') && lot.expires_on >= date;
}

export function prepareSourceReturn(review, allocation, physicalQuantity, date, key) {
  const lot = review.lots.find(row => String(row.allocation_no) === allocation);
  const checked = parsed(physicalQuantity);
  ensure(validId(key) && lot && eligibleSourceReturn(lot, review, date) && checked === lot.isolated_at_source);
  return { client_request_id: key, expected_unit: review.requested_unit,
    lines: [{ allocation_no: lot.allocation_no, source_batch_id: lot.source_batch_id, verified_physical_quantity: checked }] };
}

export function readTransferExceptionReceipt(value, requestId, command = null) {
  ensure(exact(value, ['kind', 'transfer_id', 'recorded_at', 'reviewed']) && validId(value.transfer_id)
    && validTimestamp(value.recorded_at) && validId(requestId));
  const isolation = value.kind === 'isolation_recorded';
  ensure(isolation || value.kind === 'verified_source_return_released');
  const body = value.reviewed;
  ensure(exact(body, isolation ? [...commonBodyKeys, 'reason'] : commonBodyKeys)
    && body.client_request_id === requestId && typeof body.expected_unit === 'string'
    && (!isolation || exceptionReasons.has(body.reason)) && bounded(body.lines));
  ensure(body.lines.every(line => isolation
    ? exact(line, [...identityKeys, ...countKeys]) && validIdentity(line) && countKeys.every(key => amount(line[key]))
    : exact(line, [...identityKeys, 'verified_physical_quantity']) && validIdentity(line)
      && amount(line.verified_physical_quantity) && line.verified_physical_quantity > 0) && ordered(body.lines));
  ensure(!command || (value.kind === command.kind && value.transfer_id === command.transferId && same(body, command.body)));
  return structuredClone(value);
}
