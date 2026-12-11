import { v2Api, v2ApiWithResponseValidation } from '@/lib/api/v2/client'

const statuses = new Set(['pending', 'held', 'completed', 'overridden'])
const requiredBlockers = ['discharge_summary', 'nursing_release']
const blockerLabels = {
  discharge_summary: 'Discharge summary',
  nursing_release: 'Nursing release',
  billing_clearance: 'Billing clearance',
  pharmacy_clearance: 'Pharmacy clearance',
}

const isTime = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value))
const cleared = (blocker) => ['completed', 'overridden'].includes(blocker.status)
const isRevision = (value) => Number.isSafeInteger(value) && value >= 0

function projection(value, target) {
  if (value?.id !== target.caseId || value.admission_case_id !== target.admissionId
    || value.patient_id !== target.patientId || typeof value.ward_id !== 'string'
    || !['requested', 'completed', 'cancelled'].includes(value.status)
    || (value.status === 'completed' && !isTime(value.discharged_at))) {
    throw new Error('The exact discharge could not be confirmed.')
  }
  return value
}

export async function readExactDischarge(target, signal) {
  const api = v2ApiWithResponseValidation((response) => projection(response?.data, target))
  return (await api.getDischargeById({ id: target.caseId }, { signal })).data
}

export async function readFinalization(target, signal) {
  const [discharge, admissionResult] = await Promise.all([
    readExactDischarge(target, signal),
    v2Api.getAdmissionCaseById({ id: target.admissionId }, { signal }),
  ])
  const admission = admissionResult?.data
  if (admission?.id !== target.admissionId || admission.patient_id !== target.patientId
    || admission.ward_id !== discharge.ward_id || !isRevision(admission.placement_revision)) {
    throw new Error('The exact admission could not be confirmed.')
  }
  if (discharge.status !== 'requested' || admission.status !== 'discharge_pending') {
    return { ready: false, message: 'The admission and discharge are no longer pending finalization.' }
  }
  const cancellationRevision = discharge.cancellation_revision
  if (!isRevision(cancellationRevision)) {
    throw new Error('The current discharge cancellation revision could not be confirmed.')
  }
  const blockers = discharge.blockers
  if (!Array.isArray(blockers)) throw new Error('The current discharge blockers could not be confirmed.')
  const kinds = new Set(blockers.map((blocker) => blocker?.blocker_type))
  if (blockers.length !== kinds.size
    || requiredBlockers.some((kind) => !kinds.has(kind))
    || blockers.some((blocker) => !blocker || !Object.hasOwn(blockerLabels, blocker.blocker_type)
      || (blocker.blocking !== true && (blocker.blocker_type !== 'billing_clearance' || blocker.blocking !== false)) || !statuses.has(blocker.status)
      || ((blocker.status === 'completed' || blocker.completed_at !== null) && !isTime(blocker.completed_at)))) {
    throw new Error('The current discharge blockers could not be confirmed.')
  }
  const clinicalBlockers = blockers.filter(blocker => blocker.blocking)
  if (!clinicalBlockers.every(cleared)) return { ready: false, message: 'The current discharge still has open blockers.' }
  const reviewed = clinicalBlockers.map(({ blocker_type, status, completed_at }) => ({
    kind: blocker_type, label: blockerLabels[blocker_type], status, completedAt: completed_at,
  })).sort((left, right) => left.kind.localeCompare(right.kind))
  return {
    ready: true,
    blockers: reviewed,
    cancellationRevision,
    placementRevision: admission.placement_revision,
    stamp: JSON.stringify([
      admission.ward_id, admission.placement_revision, discharge.encounter_id, discharge.visit_id,
      discharge.requested_at, cancellationRevision, reviewed,
    ]),
  }
}

export async function finalizeExactDischarge(target, { cancellationRevision, placementRevision }, signal) {
  if (!isRevision(cancellationRevision) || !isRevision(placementRevision)) {
    throw new Error('Current discharge cancellation and placement revisions are required.')
  }
  const api = v2ApiWithResponseValidation((response) => {
    const result = projection(response?.data, target)
    if (result.status !== 'completed' || !isTime(result.discharged_at)) {
      throw new Error('The final discharge result could not be confirmed.')
    }
  })
  const response = await api.postDischargeComplete({ id: target.caseId }, {
    query: {
      expected_cancellation_revision: cancellationRevision,
      expected_placement_revision: placementRevision,
    },
    signal,
  })
  return response.data.discharged_at
}
