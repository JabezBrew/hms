import { observedLabResult, observationUnavailable } from '@/features/laboratory/ordered-definition/model'

// Keep the original wire object untouched for conditional reads. The compatibility
// names point to the same arrays, including an explicitly empty active list.
export function projectChronicleStartup(data) {
  const { summaries, active_context: context } = data
  const vitals = summaries.vitals ?? data.chart_entries ?? []
  return {
    ...data,
    active_encounter: context ? context.encounter : data.active_encounter,
    active_admission: context ? context.admission : data.active_admission,
    active_medications: summaries.medications ?? data.active_medications ?? [],
    allergies: summaries.allergies ?? data.allergies ?? [],
    problems: summaries.problems ?? data.problems ?? [],
    chart_entries: vitals,
    latest_vitals: vitals[0] ?? null,
    lab_results: summaries.labs,
  }
}

export function validateTimelineResponse(response) {
  if (!Array.isArray(response?.data)) throw observationUnavailable()
  for (const entry of response.data) {
    const type = entry?.type || entry?.entry_type
    if (type === 'lab_result' || type === 'lab_order') observedLabResult(entry.data)
  }
}

export function validateStartupResponse(response) {
  const data = response?.data
  if (!Array.isArray(data?.summaries?.labs)) throw observationUnavailable()
  for (const result of data.summaries.labs) {
    observedLabResult(result)
    if (result.previous !== undefined) {
      if (!Array.isArray(result.previous) || result.previous.length > 4) throw observationUnavailable()
      result.previous.forEach(observedLabResult)
    }
  }
  // An older server may send both copies. Neither can mask an invalid observation.
  if (Object.hasOwn(data, 'lab_results')) {
    if (!Array.isArray(data.lab_results)) throw observationUnavailable()
    data.lab_results.forEach(observedLabResult)
  }
  validateTimelineResponse(data.timeline)
}
