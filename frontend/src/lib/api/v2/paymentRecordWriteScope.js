import { paymentCommandId, validatePaymentCommandReceipt } from '@/features/billing/paymentCommand';
import { getV2ClientScopeKey } from './session';
import { currentNetworkAuthorityScope } from './networkAccessGuard';
import { prepareWriteIntent } from './writeReplayPolicy';

const PAYMENTS = '/api/v2/billing/payments';
const FAMILY = 'api/v2/billing/payment-recording';

export function classifyPaymentRecordScope(request) {
  if (request.method === 'POST' && request.resolvedPath === PAYMENTS) {
    return {
      family: FAMILY,
      primary: request.body.invoice_id,
      retryTemplate: `POST ${PAYMENTS}`,
    };
  }
  const { id: invoiceId, client_request_id: requestId } = request.pathParams ?? {};
  if (request.method !== 'GET' || !paymentCommandId(invoiceId) || !paymentCommandId(requestId)) {
    return { excludeRead: true };
  }

  return {
    family: FAMILY,
    receiptRequestId: requestId,
    receiptMatches({ data }, principal) {
      try {
        validatePaymentCommandReceipt(data, { actorId: principal?.id, invoiceId, requestId });
        return true;
      } catch {
        return false;
      }
    },
    receiptFingerprint({ data }, digest) {
      return digest(prepareWriteIntent({
        path: PAYMENTS,
        resolvedPath: PAYMENTS,
        query: {},
        body: data.reviewed_input,
      }, 'POST').input);
    },
  };
}

export async function paymentRecordRecoveryCandidate(store, origin, invoiceId) {
  const current = () => {
    const active = store.current();
    return origin.scope && active.scope === origin.scope && active.activation === origin.activation
      && origin.context?.authority === currentNetworkAuthorityScope()
      && origin.context?.transport === getV2ClientScopeKey();
  };
  if (!current() || !paymentCommandId(invoiceId)) return null;

  const [family, reference] = await Promise.all([
    store.digest(`family:${FAMILY}`),
    store.digest(`reference:${invoiceId.toLowerCase()}`),
  ]);
  if (!current()) return null;

  const entries = store.load().entries.filter((entry) => entry.scope === origin.scope
    && entry.family === family && entry.primary_reference === reference);
  const entry = entries[0];
  if (entries.length !== 1 || store.active(entry.id) || !paymentCommandId(entry.uuid)) return null;
  return { requestId: entry.uuid, entryId: entry.id };
}
