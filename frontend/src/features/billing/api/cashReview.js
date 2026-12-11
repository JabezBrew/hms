import { v2Api, v2ApiWithResponseValidation } from '@/lib/api/v2/client';

function validClose(close) {
  return typeof close?.closed_at === 'string'
    && Number.isFinite(Date.parse(close.closed_at))
    && /^[A-Z]{3}$/.test(close.currency)
    && [close.expected_cash_minor, close.counted_cash_minor, close.variance_minor].every(Number.isSafeInteger)
    && close.counted_cash_minor - close.expected_cash_minor === close.variance_minor;
}

function readReview(envelope, sessionId) {
  const detail = envelope?.data;
  if (detail?.cash_session_id !== sessionId || !validClose(detail?.close)) {
    throw new Error('The saved cash session could not be confirmed.');
  }
  const review = detail.review;
  if (review !== null && (!validClose(review?.close)
      || typeof review.reviewed_by_user_id !== 'string' || !Number.isFinite(Date.parse(review.reviewed_at))
      || (review.notes !== null && typeof review.notes !== 'string'))) {
    throw new Error('The cash review could not be confirmed.');
  }
  return detail;
}

export const cashReviewApi = {
  async detail(sessionId, { signal } = {}) {
    return readReview(await v2Api.getCashSessionReview({ id: sessionId }, { signal }), sessionId);
  },
  async receipt(sessionId, requestId, { signal } = {}) {
    const envelope = await v2Api.getCashSessionReview({ id: sessionId }, { query: { request_id: requestId }, signal });
    const detail = readReview(envelope, sessionId);
    if (!detail.review) throw new Error('The original review could not be confirmed.');
    return detail;
  },
  async record(sessionId, request) {
    const client = v2ApiWithResponseValidation((envelope) => {
      const { review } = readReview(envelope, sessionId);
      if (!review || review.close.closed_at !== request.expected_closed_at || review.notes !== request.notes) {
        throw new Error('The saved review did not match the submitted evidence.');
      }
    });
    return (await client.postCashSessionReview({ id: sessionId }, request)).data;
  },
};
