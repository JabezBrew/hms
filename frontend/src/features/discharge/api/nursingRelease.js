import { v2ApiWithResponseValidation } from '@/lib/api/v2/client'

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i
export const isNursingReleaseId = (value) => typeof value === 'string' && uuid.test(value)
export const MAX_RELEASE_TEXT_LENGTH = 2_000
const whitespace = /\p{White_Space}/u

export function normalizeReleaseText(value) {
  let start = 0
  let end = value.length
  while (start < end && whitespace.test(value[start])) start += 1
  while (start < end && whitespace.test(value[end - 1])) end -= 1
  return value.slice(start, end)
}
const validTime = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value))
const validText = (value) => typeof value === 'string' && Boolean(normalizeReleaseText(value))

export function releaseProjection(value, target) {
  if (!isNursingReleaseId(value?.discharge_case_id) || value.admission_case_id !== target.admissionId
    || !isNursingReleaseId(value.patient_id) || (target.patientId && value.patient_id !== target.patientId)
    || !isNursingReleaseId(value.ward_id) || (target.wardId && value.ward_id !== target.wardId)
    || (target.caseId && value.discharge_case_id !== target.caseId)
    || !['requested', 'completed', 'cancelled'].includes(value.discharge_status)
    || !['not_recorded', 'recorded', 'incomplete'].includes(value.release_status)
    || typeof value.can_record !== 'boolean' || typeof value.recorded_by_current_user !== 'boolean'
    || (value.recorded_at !== null && !validTime(value.recorded_at))
    || ![value.education, value.instructions].every((text) => text === null || typeof text === 'string')
    || (value.can_record && (value.discharge_status !== 'requested' || value.release_status !== 'not_recorded'))
    || (value.recorded_by_current_user && value.release_status !== 'recorded')
    || (value.release_status === 'not_recorded' && [value.recorded_at, value.education, value.instructions].some((field) => field !== null))
    || (value.release_status === 'recorded' && (!validTime(value.recorded_at) || !validText(value.education) || !validText(value.instructions)))) {
    throw new Error('The exact nursing release could not be confirmed.')
  }
  return value
}

export function matchesRecordedRelease(value, draft) {
  return value.release_status === 'recorded' && value.recorded_by_current_user
    && value.education === draft.education && value.instructions === draft.instructions
}

export async function readNursingRelease(target, signal) {
  const api = v2ApiWithResponseValidation(({ data }) => releaseProjection(data, target))
  const response = await api.getAdmissionNursingRelease({ id: target.admissionId }, { signal })
  return response.data
}

export async function recordNursingRelease(target, draft, signal) {
  const api = v2ApiWithResponseValidation(({ data }) => {
    if (data?.id !== target.caseId || data.admission_case_id !== target.admissionId
      || data.patient_id !== target.patientId || data.ward_id !== target.wardId) {
      throw new Error('The nursing release response could not be confirmed.')
    }
  })
  return api.postDischargeNursingRelease({ id: target.caseId }, {
    ...draft, expected_ward_id: target.wardId,
  }, { signal })
}
