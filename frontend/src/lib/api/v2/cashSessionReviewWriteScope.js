import { prepareWriteIntent } from './writeReplayPolicy';

const FAMILY = 'api/v2/billing/cash-session-reviews';
const PATH = '/api/v2/billing/cash-sessions/{id}/review';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function classifyCashSessionReviewScope(path, request) {
  const sessionId = request.pathParams?.id;
  if (!UUID.test(sessionId ?? '')) return { excludeRead: true };
  if (request.method === 'POST') {
    return { family: FAMILY, primary: sessionId, retryTemplate: 'POST /api/v2/billing/cash-sessions/:id/review', excludeRead: true };
  }
  const requestId = request.query?.request_id;
  if (!UUID.test(requestId ?? '')) return { excludeRead: true };
  return {
    family: FAMILY,
    receiptRequestId: requestId,
    receiptMatches: ({ data }, principal) => data?.cash_session_id === sessionId
      && Boolean(data.review?.close?.closed_at)
      && data.review.reviewed_by_user_id === principal?.id,
    receiptFingerprint: ({ data }, digest) => digest(prepareWriteIntent({
      path: PATH,
      resolvedPath: path,
      query: {},
      body: { client_request_id: requestId, expected_closed_at: data.review.close.closed_at, notes: data.review.notes },
    }, 'POST').input),
  };
}

export async function cashSessionReviewRecoveryCandidate(store, sessionId) {
  const origin = store.current();
  if (!origin.scope || !UUID.test(sessionId ?? '')) return null;
  const [family, reference] = await Promise.all([
    store.digest(`family:${FAMILY}`),
    store.digest(`reference:${sessionId.toLowerCase()}`),
  ]);
  if (store.current().activation !== origin.activation) return null;
  const entries = store.load().entries.filter((entry) => entry.scope === origin.scope
    && entry.family === family && entry.primary_reference === reference);
  if (entries.length !== 1 || store.active(entries[0].id) || !UUID.test(entries[0].uuid ?? '')) return null;
  return { requestId: entries[0].uuid, reviewId: entries[0].id };
}
