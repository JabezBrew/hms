import { v2Api, v2ApiWithResponseValidation } from '@/lib/api/v2/client';
import { readTransferCommandReceipt, readTransferForReview, TRANSFER_COMMAND_ROUTE, TRANSFER_RECEIPT_ROUTE } from './commandModel';

import { exceptionOperationsAvailable, readStockTransferException } from './exceptionApi';

export async function stockTransferWorkflowAvailability() {
  const { operations } = await import('@/lib/api/v2/generated/client');
  const lifecycle = operations.postStockTransferCommand?.path === TRANSFER_COMMAND_ROUTE
    && operations.getStockTransferCommand?.path === TRANSFER_RECEIPT_ROUTE;
  return { lifecycle, exceptions: lifecycle && exceptionOperationsAvailable(operations) };
}

export async function reviewStockTransfer(row, action, signal) {
  const [response, custody] = await Promise.all([
    v2Api.getStockTransferById({ id: row.id }, { signal }),
    action === 'receive' ? readStockTransferException(row, signal) : null,
  ]);
  return { transfer: readTransferForReview(response?.data, row, action), lots: custody?.lots ?? null };
}

export async function writeStockTransferCommand(command, signal) {
  const { transferId, body } = command;
  const validate = response => readTransferCommandReceipt(response?.data, body.client_request_id, command);
  const response = await v2ApiWithResponseValidation(validate).postStockTransferCommand({ id: transferId }, body, { signal });
  return { response, receipt: validate(response) };
}

export async function readStockTransferReceipt(requestId, signal) {
  const response = await v2Api.getStockTransferCommand({ client_request_id: requestId }, { signal });
  return { response, receipt: readTransferCommandReceipt(response?.data, requestId) };
}
