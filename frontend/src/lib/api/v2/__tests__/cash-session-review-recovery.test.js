import { describe, expect, it } from 'vitest';
import { classifyWriteScope } from '../writeScopeRouter';
import { prepareWriteIntent } from '../writeReplayPolicy';

const id = '71919191-9191-4191-8191-000000000001';
const requestId = '71919191-9191-4191-8191-000000000002';
const reviewerId = '71919191-9191-4191-8191-000000000003';
const otherReviewer = '71919191-9191-4191-8191-000000000004';
const path = '/api/v2/billing/cash-sessions/{id}/review';
const resolvedPath = path.replace('{id}', id);
const body = { client_request_id: requestId, expected_closed_at: '2026-12-10T08:00:00Z', notes: 'Synthetic note' };

describe('cash session review recovery', () => {
  it('keeps normal close and current review reads outside original-receipt recovery', async () => {
    const currentReview = await classifyWriteScope({ method: 'GET', resolvedPath, pathParams: { id } });
    const close = await classifyWriteScope({ method: 'GET', resolvedPath: resolvedPath.replace('/review', ''), pathParams: { id } });
    expect(currentReview).toEqual({ excludeRead: true });
    expect(close).toBeNull();
  });

  it('binds original review proof to the exact request, session, reviewer and submitted close evidence', async () => {
    const post = await classifyWriteScope({ method: 'POST', path, resolvedPath, pathParams: { id }, query: {}, body });
    const receipt = await classifyWriteScope({ method: 'GET', resolvedPath, pathParams: { id }, query: { request_id: requestId } });
    const evidence = { data: { cash_session_id: id, review: {
      reviewed_by_user_id: reviewerId, notes: body.notes, close: { closed_at: body.expected_closed_at },
    } } };
    expect(post.retryTemplate).toBe('POST /api/v2/billing/cash-sessions/:id/review');
    expect(receipt.family).toBe(post.family);
    expect(receipt.receiptRequestId).toBe(requestId);
    expect(receipt.receiptMatches(evidence, { id: otherReviewer })).toBe(false);
    expect(receipt.receiptMatches(evidence, { id: reviewerId })).toBe(true);
    const expected = prepareWriteIntent({ path, resolvedPath, query: {}, body }, 'POST').input;
    expect(receipt.receiptFingerprint(evidence, (value) => value)).toBe(expected);
    evidence.data.review.notes = 'Different synthetic note';
    expect(receipt.receiptFingerprint(evidence, (value) => value)).not.toBe(expected);
  });
});
