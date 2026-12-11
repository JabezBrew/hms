const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const PAYMENT_METHODS = new Set(['cash', 'mobile_money', 'card', 'bank_transfer']);

export const paymentCommandId = (value) => typeof value === 'string' && UUID.test(value);

export function validatePaymentCommandReceipt(receipt, { actorId, invoiceId, requestId, request }) {
  const input = receipt?.reviewed_input;
  const result = receipt?.result;
  if (!paymentCommandId(actorId) || receipt?.actor_user_id !== actorId
    || !paymentCommandId(invoiceId) || input?.invoice_id !== invoiceId
    || !paymentCommandId(requestId) || input?.client_request_id !== requestId
    || !PAYMENT_METHODS.has(input.method)
    || !Number.isSafeInteger(input.amount_minor) || input.amount_minor <= 0
    || (input.method === 'cash' ? !paymentCommandId(input.cash_session_id) : input.cash_session_id !== null)
    || (request && ['method', 'amount_minor', 'cash_session_id'].some((field) => input[field] !== request[field]))
    || !paymentCommandId(result?.id)
    || typeof result.receipt_number !== 'string' || !result.receipt_number.trim()
    || !/^[A-Z]{3}$/.test(result.currency)
    || result.status !== 'recorded'
    || !Number.isFinite(Date.parse(result.paid_at))) {
    throw new Error('The original payment could not be confirmed.');
  }
  return receipt;
}

export function paymentOutcomeUnconfirmed(error) {
  return Boolean(error && (error.status === 0 || error.status >= 500
    || error.status == null || error.data?.error?.code?.endsWith('_unconfirmed')));
}
