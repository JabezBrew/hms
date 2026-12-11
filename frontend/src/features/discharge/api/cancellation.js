import { v2ApiWithResponseValidation } from '@/lib/api/v2/client'

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
export const isDischargeCancellationId = (value) => typeof value === 'string' && uuid.test(value)
export const MAX_DISCHARGE_CANCELLATION_REASON = 240
const isRevision = (value) => Number.isSafeInteger(value) && value >= 0

function validEvidence(evidence) {
  return isDischargeCancellationId(evidence?.id)
    && isDischargeCancellationId(evidence.cancelled_by_user_id)
    && typeof evidence.cancelled_by_current_user === 'boolean'
    && typeof evidence.cancelled_at === 'string'
    && Number.isFinite(Date.parse(evidence.cancelled_at))
    && (evidence.reason === null || typeof evidence.reason === 'string')
}

export function dischargeCancellationProjection(value, target) {
  if (value?.discharge_case_id !== target.caseId
    || !isDischargeCancellationId(value.admission_case_id)
    || (target.admissionId && value.admission_case_id !== target.admissionId)
    || !isDischargeCancellationId(value.patient_id)
    || (target.patientId && value.patient_id !== target.patientId)
    || !isDischargeCancellationId(value.ward_id)
    || !['requested', 'cancelled', 'completed'].includes(value.status)
    || typeof value.can_cancel !== 'boolean'
    || (value.can_cancel && (value.status !== 'requested' || !isRevision(value.placement_revision)))
    || !isRevision(value.cancellation_revision)
    || (value.evidence !== null && (value.status !== 'cancelled'
      || !value.cancellation_revision || !validEvidence(value.evidence)))) {
    throw new Error('The exact discharge cancellation could not be confirmed.')
  }
  return value
}

export async function readDischargeCancellation(target, signal) {
  const api = v2ApiWithResponseValidation(({ data }) => dischargeCancellationProjection(data, target))
  const response = await api.getDischargeCancellation({ id: target.caseId }, { signal })
  return response.data
}

export function cancelExactDischarge(target, review, reason, signal) {
  if (!isRevision(review.cancellation_revision) || !isRevision(review.placement_revision)) {
    throw new Error('Current discharge cancellation and placement revisions are required.')
  }
  const api = v2ApiWithResponseValidation(({ data }) => {
    if (data?.id !== target.caseId || data.admission_case_id !== target.admissionId
      || data.patient_id !== target.patientId || data.status !== 'cancelled') {
      throw new Error('The cancellation response could not be confirmed.')
    }
  })
  return api.postDischargeCancel({ id: target.caseId }, {
    reason,
    expected_cancellation_revision: review.cancellation_revision,
    expected_placement_revision: review.placement_revision,
  }, { signal })
}

export function matchesCancellation(value, review, reason, actorId) {
  return value.status === 'cancelled'
    && value.cancellation_revision === review.cancellation_revision + 1
    && value.evidence?.cancelled_by_current_user === true
    && value.evidence.cancelled_by_user_id === actorId && value.evidence.reason === reason
}
