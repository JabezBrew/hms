import { v2Api, v2ApiWithResponseValidation } from '@/lib/api/v2/client';
import { factorApi } from '@/features/auth/api';
import { clockInstant } from '@/features/auth/clock';
import { serverClock } from '@/shared/lib/serverClock';
import { EXCEPTION_RECEIPT_ROUTE, EXCEPTION_REVIEW_ROUTE, ISOLATION_ROUTE, RETURN_RELEASE_ROUTE, readTransferException, readTransferExceptionReceipt } from './exceptionModel';

export const exceptionOperationsAvailable = operations =>
  operations.getStockTransferExceptionReview?.path === EXCEPTION_REVIEW_ROUTE
  && operations.postStockTransferIsolation?.path === ISOLATION_ROUTE
  && operations.postStockTransferReturnRelease?.path === RETURN_RELEASE_ROUTE
  && operations.getStockTransferExceptionCommand?.path === EXCEPTION_RECEIPT_ROUTE;

export async function readStockTransferException(row, signal) {
  const response = await v2Api.getStockTransferExceptionReview({ id: row.id }, { signal });
  return readTransferException(response?.data, row);
}

export async function writeStockTransferException(command, signal) {
  const { transferId, kind, body } = command;
  const operation = kind === 'isolation_recorded' ? 'postStockTransferIsolation' : 'postStockTransferReturnRelease';
  const validate = response => readTransferExceptionReceipt(response?.data, body.client_request_id, command);
  const response = await v2ApiWithResponseValidation(validate)[operation]({ id: transferId }, body, { signal });
  return { response, receipt: validate(response) };
}

export async function readStockTransferExceptionReceipt(requestId, signal) {
  const response = await v2Api.getStockTransferExceptionCommand({ client_request_id: requestId }, { signal });
  return { response, receipt: readTransferExceptionReceipt(response?.data, requestId) };
}

export async function readReturnCredential(signal) {
  const proof = await factorApi.assurance({ signal });
  const clock = serverClock(proof);
  if (!clock) return null;
  try {
    clock.assertResponse();
    const span = clockInstant(proof.password_fresh_until) - clockInstant(proof.password_verified_at);
    if (span < 0n || span > 900000000000n) return null;
    const remaining = () => {
      try {
        clock.assertResponse();
        return signal.aborted ? 0 : Math.max(0, Math.min(clock.tokenRemaining(), clock.remaining(proof.password_fresh_until)));
      } catch { return 0; }
    };
    const currentDay = () => {
      try {
        if (remaining() <= 0) return null;
        return new Date(Number((clock.database + clock.elapsed()) / 1000000n)).toISOString().slice(0, 10);
      } catch { return null; }
    };
    return currentDay() ? { currentDay, remaining } : null;
  } catch { return null; }
}
