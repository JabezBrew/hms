import { labSummaryTime } from '../chronicle/labSummaryTime'
import { clearPatientNoteDrafts } from '@/features/clinical-notes/noteDraftSession'
import { patientsApi as basePatientsApi } from '@/lib/api/patients'
import { myPatientsApi } from '@/lib/api/my-patients'
import { v2Request } from '@/lib/api/v2/client'
import { handleV2ApiError } from '@/lib/api/v2/errors'
import { isCurrentReadDenial } from '@/lib/api/v2/readDenials'
import { observedLabResult, observationUnavailable, observationErrorCode } from '@/features/laboratory/ordered-definition/model'

function rethrowAbortError(error) {
  if (error?.name === 'AbortError') {
    throw error
  }
}

function throwV2Error(error, message) {
  rethrowAbortError(error)
  if (isCurrentReadDenial(error) || observationErrorCode(error) === 'laboratory_observation_unavailable') throw error
  const wrapped = new Error(handleV2ApiError(error, message))
  if (error?.status) {
    wrapped.status = error.status
  }
  throw wrapped
}

function compactDefined(value = {}) {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined && entry !== null && entry !== ''),
  )
}

function normalizeChronicleQuery(params = {}) {
  return compactDefined({
    cursor: params.cursor || params.next_cursor,
    limit: params.limit || params.pageSize || params.page_size,
    type: params.type || params.entry_type,
    search: params.search,
    encounter_id: params.encounterId || params.encounter_id,
  })
}

function normalizeStatus(value) {
  return typeof value === 'string' ? value.replace(/_/g, '-') : value
}

function adaptPatient(patient) {
  if (!patient) {
    return patient
  }
  return {
    id: patient.id,
    medical_record_number: patient.patient_code,
    mrn: patient.patient_code,
    first_name: patient.first_name,
    last_name: patient.last_name,
    name: patient.display_name,
    date_of_birth: patient.date_of_birth,
    gender: patient.sex,
    registry_status: patient.status,
    created_at: patient.created_at,
    updated_at: patient.updated_at,
    local_data: {
      id: patient.id,
      medical_record_number: patient.patient_code,
      first_name: patient.first_name,
      last_name: patient.last_name,
      date_of_birth: patient.date_of_birth,
      gender: patient.sex,
    },
  }
}

function adaptEncounter(encounter) {
  if (!encounter) {
    return null
  }
  const linkedAdmission = encounter.admission_link_ambiguous === true ? null : adaptAdmission(encounter.admission)
  if (linkedAdmission && (linkedAdmission.patient_id !== encounter.patient_id || linkedAdmission.encounter_id !== encounter.id)) {
    throw new Error('The selected encounter admission could not be confirmed.')
  }
  return {
    ...encounter,
    admission: linkedAdmission,
    ...(linkedAdmission ? { admission_id: linkedAdmission.admission_id } : encounter.admission_link_ambiguous === true ? { admission_id: null } : {}),
    status: normalizeStatus(encounter.status),
    type: encounter.encounter_type,
    start_time: encounter.started_at,
    end_time: encounter.ended_at,
  }
}

function adaptAdmission(admission) {
  if (!admission) {
    return null
  }
  return {
    ...admission,
    id: admission.admission_id,
    admission_id: admission.admission_id,
    status: normalizeStatus(admission.status),
    bed_number: admission.bed_code || null,
  }
}

function adaptLabResult(value) {
  const result = observedLabResult(value)
  return {
    ...result,
    name: result.test_name,
    timestamp: labSummaryTime(result),
    is_abnormal: result.is_critical === true,
  }
}

function adaptTimelineEntry(entry, patientId, fullClinical) {
  if (!entry) {
    return entry
  }
  if ([entry.patient_id, entry.data?.patient_id].some(id => id && patientId && id !== patientId)) {
    throw new Error('The timeline record does not belong to the selected patient.')
  }
  const type = entry.type || entry.entry_type
  if (fullClinical !== true && (type === 'note' || type?.endsWith('_note') || type === 'note_amendment')) {
    // Do not retain protected projections when a mounted chart loses its full
    // read proof, even if a malformed or stale response still contains them.
    return {
      id: entry.id || entry.entry_id,
      type,
      entry_type: type,
      timestamp: entry.occurred_at || entry.timestamp,
      encounter_id: entry.encounter_id,
      title: entry.title,
      data: { status: entry.data?.status },
    }
  }
  const lab = type === 'lab_result' || type === 'lab_order' ? observedLabResult(entry.data) : null
  return {
    ...entry,
    id: entry.id || entry.entry_id,
    type,
    entry_type: entry.entry_type || type,
    timestamp: entry.occurred_at || entry.timestamp,
    patient_id: entry.patient_id || entry.data?.patient_id,
    version: entry.version ?? entry.data?.version,
    author: entry.author || entry.data?.author_display_name || entry.data?.author_name,
    content: lab?.ordered_definition.state === 'captured' ? lab.ordered_definition.name : entry.summary || entry.title || '',
    ...(lab ? { title: lab.test_name } : {}),
    data: lab || entry.data || {},
  }
}

function adaptChronicleListResponse(response, patientId, fullClinical) {
  const page = response?.page || {}
  const results = Array.isArray(response?.data)
    ? response.data.map(entry => adaptTimelineEntry(entry, patientId, fullClinical))
    : Array.isArray(response?.results)
      ? response.results.map(entry => adaptTimelineEntry(entry, patientId, fullClinical))
      : []
  const hasNext = Boolean(page.has_next || response?.has_next)
  return {
    results,
    fullClinical: fullClinical === true,
    count: results.length,
    page: response?.page_number || 1,
    page_size: page.limit || response?.page_size || results.length,
    has_next: hasNext,
    has_previous: false,
    next_cursor: page.next_cursor || response?.next_cursor || null,
  }
}

function adaptChronicleStartup(response, patientId) {
  const data = response?.data || response || {}
  if (!patientId || data.patient?.id !== patientId) {
    throw new Error('The selected patient could not be confirmed.')
  }
  const activeEncounter = adaptEncounter(data.active_context?.encounter || data.active_encounter)
  const activeAdmission = adaptAdmission(data.active_context?.admission || data.active_admission)
  const encounters = Array.isArray(data.encounters)
    ? data.encounters.flatMap((encounter) => {
      const adaptedEncounter = adaptEncounter(encounter)
      return adaptedEncounter ? [adaptedEncounter] : []
    })
    : activeEncounter
      ? [activeEncounter]
      : []
  if ([activeEncounter, activeAdmission, ...encounters].some(record => record?.patient_id && record.patient_id !== patientId)) {
    throw new Error('The patient for the selected visit could not be confirmed.')
  }
  const labs = Array.isArray(data.lab_results)
    ? data.lab_results.map(adaptLabResult)
    : Array.isArray(data.summaries?.labs)
      ? data.summaries.labs.map(adaptLabResult)
      : []

  return {
    ...data,
    patient: adaptPatient(data.patient),
    active_context: {
      ...(data.active_context || {}),
      encounter: activeEncounter,
      admission: activeAdmission,
    },
    active_encounter: activeEncounter,
    active_admission: activeAdmission,
    encounters,
    active_medications: data.active_medications || data.summaries?.medications || [],
    allergies: data.allergies || data.summaries?.allergies || [],
    problems: data.problems || data.summaries?.problems || [],
    lab_results: labs,
    summaries: { ...(data.summaries || {}), labs },
    timeline: adaptChronicleListResponse(data.timeline, patientId, data.permissions?.can_view_full_clinical),
  }
}

function validateTimelineResponse(response) {
  if (!Array.isArray(response?.data)) throw observationUnavailable()
  response.data.forEach(entry => adaptTimelineEntry(entry))
}
function validateStartupResponse(response) {
  const data = response?.data
  if (!data || !Array.isArray(data.lab_results) || !Array.isArray(data.summaries?.labs)) throw observationUnavailable()
  data.lab_results.forEach(observedLabResult)
  data.summaries.labs.forEach(observedLabResult)
  validateTimelineResponse(data.timeline)
}

async function getPatientChronicleStartup(id, params = {}, options = {}) {
  try {
    const response = await v2Request({
      method: 'GET',
      path: '/api/v2/patients/{id}/chronicle',
      validateResponse: validateStartupResponse,
      onReadDenied: () => clearPatientNoteDrafts(id),
      pathParams: { id },
      query: normalizeChronicleQuery(params),
      signal: options.signal,
    })
    return adaptChronicleStartup(response, id)
  } catch (error) {
    throwV2Error(error, 'Failed to fetch patient Chronicle')
  }
}

async function getPatientChronicleTimeline(id, params = {}, options = {}) {
  try {
    const response = await v2Request({
      method: 'GET',
      path: '/api/v2/patients/{id}/chronicle/timeline',
      validateResponse: validateTimelineResponse,
      onReadDenied: () => clearPatientNoteDrafts(id),
      pathParams: { id },
      query: normalizeChronicleQuery(params),
      signal: options.signal,
    })
    return adaptChronicleListResponse(response, id, params.fullClinical)
  } catch (error) {
    throwV2Error(error, 'Failed to fetch patient Chronicle timeline')
  }
}

export const patientsApi = {
  ...basePatientsApi,
  getPatientChronicleStartup,
  getPatientChronicleTimeline,
}

export { myPatientsApi }
