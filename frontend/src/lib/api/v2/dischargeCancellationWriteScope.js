import { dischargeCancellationProjection } from '@/features/discharge/api/cancellation'
import { prepareWriteIntent } from './writeReplayPolicy'

const family = 'api/v2/discharges/cancellation'

function reviewFingerprint(request, digest) {
  // Placement fences a new write. The saved event identifies the cancellation
  // by its case, actor, reason, and cancellation revision.
  const { expected_placement_revision: _placement, ...body } = request.body
  return digest(prepareWriteIntent({ ...request, body }, 'POST').input)
}

export function classifyDischargeCancellationScope(path, request) {
  const match = /^\/api\/v2\/discharges\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/(cancel|cancellation)$/i.exec(path)
  if (!match) return null
  const [, caseId, operation] = match
  if (request.method === 'POST' && operation === 'cancel'
    && Number.isSafeInteger(request.body?.expected_cancellation_revision)
    && request.body.expected_cancellation_revision >= 0) {
    return { family, primary: caseId, unkeyedReviewFingerprint: reviewFingerprint }
  }
  if (request.method !== 'GET' || operation !== 'cancellation') return null
  return {
    family,
    receiptFingerprint({ data }, digest, { principal }) {
      try {
        const result = dischargeCancellationProjection(data, { caseId })
        if (result.evidence?.cancelled_by_current_user && result.evidence.cancelled_by_user_id === principal?.id) {
          return digest(prepareWriteIntent({
            path: '/api/v2/discharges/{id}/cancel',
            resolvedPath: `/api/v2/discharges/${caseId}/cancel`,
            query: {},
            body: { reason: result.evidence.reason, expected_cancellation_revision: result.cancellation_revision - 1 },
          }, 'POST').input)
        }
      } catch {
        // Malformed or mismatched results cannot review a cancellation attempt.
      }
      return digest('discharge-cancellation:unconfirmed')
    },
  }
}
