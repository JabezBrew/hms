import { prepareWriteIntent } from './writeReplayPolicy';

const FAMILY = 'api/v2/billing/cash-session-movements';
const PATH = '/api/v2/billing/cash-sessions/{id}/movements';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function classifyCashMovementScope(path, request) {
  const sessionId = request.pathParams?.id;
  if (!UUID.test(sessionId ?? '')) return { excludeRead: true };
  if (request.method === 'POST' && !path.includes('/receipts/')) {
    return { family: FAMILY, primary: sessionId, retryTemplate: 'POST /api/v2/billing/cash-sessions/:id/movements', excludeRead: true };
  }
  const requestId = request.pathParams?.request_id;
  if (!UUID.test(requestId ?? '')) return { excludeRead: true };
  return {
    family: FAMILY,
    receiptRequestId: requestId,
    receiptMatches: ({ data }, principal) => data?.client_request_id === requestId
      && data.result?.cash_session_id === sessionId
      && data.recorded_by_user_id === principal?.id
      && data.result?.recorded_by_user_id === principal?.id,
    receiptFingerprint: ({ data }, digest) => digest(prepareWriteIntent({
      path: PATH,
      resolvedPath: path.split('/receipts/')[0],
      query: {},
      body: data.reviewed_input,
    }, 'POST').input),
  };
}

export async function cashMovementRecoveryCandidate(store, sessionId) {
  const origin = store.current();
  if (!origin.scope || !UUID.test(sessionId ?? '')) return null;
  const [family, reference] = await Promise.all([
    store.digest(`family:${FAMILY}`), store.digest(`reference:${sessionId.toLowerCase()}`),
  ]);
  if (store.current().activation !== origin.activation) return null;
  const entries = store.load().entries.filter((entry) => entry.scope === origin.scope
    && entry.family === family && entry.primary_reference === reference);
  if (entries.length !== 1 || store.active(entries[0].id) || !UUID.test(entries[0].uuid ?? '')) return null;
  return { requestId: entries[0].uuid, reviewId: entries[0].id };
}
