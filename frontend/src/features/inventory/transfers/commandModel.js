import { exact, validId, validTimestamp } from '../catalog/model';

export const TRANSFER_COMMAND_ROUTE = '/api/v2/inventory/transfers/{id}/commands';
export const TRANSFER_RECEIPT_ROUTE = '/api/v2/inventory/transfer-commands/{client_request_id}';
export const transferActionLabels = {
  approve: 'Approve', dispatch: 'Dispatch stock', receive: 'Receive stock', cancel: 'Cancel transfer',
};

const transitions = Object.freeze({
  requested: Object.freeze({ approve: 'approved', cancel: 'cancelled' }),
  approved: Object.freeze({ dispatch: 'in_transit', cancel: 'cancelled' }),
  in_transit: Object.freeze({ receive: 'completed' }),
});

const recordFields = ['id', 'item_id', 'item_name', 'from_location_id', 'to_location_id', 'quantity', 'status', 'created_at', 'requested_unit'];
const statusLabels = new Map([
  ['requested', 'Requested'], ['approved', 'Approved'], ['in_transit', 'In transit'],
  ['completed', 'Completed'], ['cancelled', 'Cancelled'], ['exception_closed', 'Exception closed'],
]);

export const transferStatusLabel = status => statusLabels.get(status) || 'Status unavailable';
const unconfirmed = () => new Error('The transfer could not be confirmed.');
const nextStatus = (status, action) => Object.hasOwn(transitions, status)
  && Object.hasOwn(transitions[status], action) ? transitions[status][action] : null;

export function transferActions(row) {
  if (!validId(row?.id) || typeof row.requested_unit !== 'string' || !Object.hasOwn(transitions, row.status)) return [];
  return Object.keys(transitions[row.status]);
}

export function readTransferForReview(value, row, action) {
  if (!exact(value, recordFields) || ![value.id, value.item_id, value.from_location_id, value.to_location_id].every(validId)
    || value.from_location_id === value.to_location_id || !Number.isSafeInteger(value.quantity) || value.quantity <= 0
    || typeof value.item_name !== 'string' || !validTimestamp(value.created_at)
    || !transferActions(value).includes(action) || recordFields.some(field => row[field] !== value[field])) {
    throw new Error('The transfer changed or is unavailable. Refresh the list and review it again.');
  }
  return Object.freeze(structuredClone(value));
}

export function transferCommandBody(clientRequestId, action, expectedStatus) {
  if (!validId(clientRequestId) || !nextStatus(expectedStatus, action)) throw unconfirmed();
  return Object.freeze({ client_request_id: clientRequestId, action, expected_status: expectedStatus });
}

export function readTransferCommandReceipt(value, requestId, command = null) {
  if (!exact(value, ['client_request_id', 'transfer_id', 'action', 'expected_status', 'status', 'recorded_at'])
    || !validId(requestId) || value.client_request_id !== requestId || !validId(value.transfer_id)
    || !nextStatus(value.expected_status, value.action) || value.status !== nextStatus(value.expected_status, value.action)
    || !validTimestamp(value.recorded_at) || (command && (value.transfer_id !== command.transferId
      || value.action !== command.body.action || value.expected_status !== command.body.expected_status))) throw unconfirmed();
  return Object.freeze(structuredClone(value));
}
