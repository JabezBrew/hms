import { groupLabPanels } from "./groupLabPanels";
import { useMemo } from "react";

import { getEncounterKind } from "@/features/patients/chronicle/chronicleEncounterUtils";
import { flattenTimelinePages } from "@/hooks/useTimelineQueries";
import { groupVitalRounds } from "./scalarVitals";

function hasDisplayValue(value) {
  return value !== null && value !== undefined && String(value).trim() !== '';
}

export function getEntryTimestamp(entry) {
  return entry?.timestamp
    || entry?.occurred_at
    || entry?.recorded_at
    || entry?.measured_at
    || entry?.created_at
    || entry?.updated_at
    || entry?.data?.timestamp
    || entry?.data?.recorded_at
    || entry?.data?.measured_at
    || entry?.data?.created_at
    || entry?.data?.updated_at
    || null;
}

function toTimestampMs(value) {
  if (!value) {
    return null;
  }

  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

function firstValidTimestamp(...values) {
  return values.find((value) => toTimestampMs(value) !== null) || null;
}

function getEncounterDisplayStart(encounter, fallbackTimestamp = null) {
  return firstValidTimestamp(
    encounter?.start_time,
    encounter?.started_at,
    encounter?.date,
    encounter?.created_at,
    fallbackTimestamp,
  );
}

function getEncounterDisplayEnd(encounter) {
  return firstValidTimestamp(encounter?.end_time, encounter?.ended_at);
}

export function formatEncounterDateRange(encounter, fallbackTimestamp = null) {
  const startTimestamp = getEncounterDisplayStart(encounter, fallbackTimestamp);
  const endTimestamp = getEncounterDisplayEnd(encounter);
  const start = startTimestamp
    ? new Date(startTimestamp).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : 'Unknown date';

  const end = endTimestamp
    ? new Date(endTimestamp).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      })
    : null;

  return end && end !== start ? `${start} – ${end}` : start;
}

export function getEncounterTitle(encounter) {
  const encounterKind = getEncounterKind(encounter);

  if (encounterKind === 'inpatient' || encounterKind === 'admission' || encounterKind === 'hospitalization') {
    return 'Inpatient Admission';
  }
  if (encounterKind === 'emergency') {
    return 'Emergency Visit';
  }
  if (encounterKind === 'outpatient') {
    return 'Outpatient Visit';
  }

  return 'Documented Visit';
}

export function formatEncounterScopeLabel(encounter, activeEncounterId) {
  if (!encounter) {
    return 'Select visit';
  }

  const encounterKind = getEncounterKind(encounter);
  const encounterTypeLabel = encounterKind === 'inpatient' || encounterKind === 'admission' || encounterKind === 'hospitalization'
    ? 'Inpatient'
    : encounterKind === 'emergency'
      ? 'Emergency'
      : encounterKind === 'outpatient'
        ? 'Outpatient'
        : 'Documented';

  const details = [formatEncounterDateRange(encounter)];

  if (encounter?.practitioner_name) {
    details.push(encounter.practitioner_name);
  }

  if (encounter?.status) {
    details.push(encounter.status);
  }

  const prefix = String(encounter?.id) === String(activeEncounterId)
    ? 'Current'
    : encounterTypeLabel;

  return `${prefix} visit - ${details.join(' • ')}`;
}

function isNoteTimelineEntry(entry) {
  const type = entry?.type || entry?.entry_type;
  return [
    'doctor_note',
    'progress_note',
    'soap_note',
    'admission_note',
    'discharge_note',
    'consult_note',
    'consultation_note',
    'nursing_note',
    'allied_health_note',
    'note',
  ].includes(type);
}

function getTimelineEntryTitle(entry) {
  return entry?.title
    || entry?.summary
    || entry?.data?.title
    || entry?.data?.note_type
    || entry?.data?.template_title
    || entry?.type
    || entry?.entry_type
    || 'Clinical entry';
}

function compactMedicationDetail(medication) {
  return [
    medication?.dosage || medication?.dose,
    medication?.route || medication?.route_display,
    medication?.frequency || medication?.frequency_display,
  ].filter(hasDisplayValue).join(' • ');
}

function compactLabDetail(lab) {
  return [
    hasDisplayValue(lab?.value) ? `${lab.value}${lab?.unit ? ` ${lab.unit}` : ''}` : null,
    lab?.timestamp
      ? new Date(lab.timestamp).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
      : null,
  ].filter(hasDisplayValue).join(' • ');
}

export function useChronicleTimelineState({
  hasNextPage,
  isFetchingNextPage,
  isTimelineLoading,
  isVisitScopePending,
}) {
  return useMemo(() => ({
    hasNextPage,
    isFetchingNextPage,
    isTimelineLoading,
    isVisitScopePending,
  }), [hasNextPage, isFetchingNextPage, isTimelineLoading, isVisitScopePending]);
}

// Keep the server's cursor order, including timestamp ties. Multiple revisions,
// specimens and tests have independent event ids even if their source is shared.
export function timelineRows(data, visitLabels, earlierVisit = false) {
  const rows = [];
  const seen = new Set();
  for (const entry of flattenTimelinePages(data)) {
    // The focused feed already carries patient-wide safety facts. Repeating
    // them under each earlier visit would imply a visit association.
    if (earlierVisit && (entry.type === 'problem' || entry.type === 'allergy')) continue;
    const identity = `${entry.entry_type || entry.type}:${entry.id}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    const row = { ...entry, timestamp: getEntryTimestamp(entry) };
    if (visitLabels && entry.encounter_id) row.visitLabel = visitLabels.get(String(entry.encounter_id));
    if (entry.entry_type === 'prescription' && entry.data) {
      const medication = entry.data;
      row.type = 'medication';
      row.data = {
        ...medication,
        name: medication.medication_name || medication.name,
        dose: medication.dosage ?? medication.dose,
        route: medication.route_display || medication.route,
        frequency: medication.frequency_display || medication.frequency,
        notes: medication.instructions || medication.notes,
      };
    }
    rows.push(row);
  }
  return groupLabPanels(groupVitalRounds(rows));
}

export function useChronicleTimelineViewModel({
  activeEncounter,
  chartContextEncounter,
  debouncedSearch,
  encounters,
  isAllVisitsScope,
  labResults,
  medications,
  patientName,
  recentVitals,
  timelineDisplayData,
}) {
  const visitLabels = useMemo(() => {
    if (!isAllVisitsScope) return null;
    return new Map((encounters || []).map(encounter => [
      String(encounter.id),
      `${getEncounterTitle(encounter)} · ${formatEncounterDateRange(encounter)}`,
    ]));
  }, [encounters, isAllVisitsScope]);

  const timelineEntries = useMemo(() => timelineRows(timelineDisplayData, visitLabels), [timelineDisplayData, visitLabels]);
  const groupedByEncounter = useMemo(() => ({
    encounters: isAllVisitsScope ? [] : (encounters || []).filter(encounter =>
      String(encounter.id) !== String(chartContextEncounter?.id)),
    debouncedSearch,
  }), [chartContextEncounter?.id, debouncedSearch, encounters, isAllVisitsScope]);
  const totalCount = timelineEntries.length;

  const mobileWorkspaceContext = useMemo(() => {
    const contextEncounter = chartContextEncounter || activeEncounter || null;
    const recentNotes = timelineEntries
      .filter(isNoteTimelineEntry)
      .slice(0, 3)
      .map((entry, index) => ({
        id: entry.id || `${entry.type || entry.entry_type || 'note'}-${getEntryTimestamp(entry) || index}`,
        title: getTimelineEntryTitle(entry),
        kind: entry.type || entry.entry_type || 'note',
        status: entry.status || entry.data?.status || null,
        timestamp: getEntryTimestamp(entry),
      }));

    return {
      patientName,
      entryCount: totalCount,
      visitLabel: isAllVisitsScope
        ? 'All history'
        : formatEncounterScopeLabel(contextEncounter, activeEncounter?.id),
      encounter: contextEncounter ? {
        id: contextEncounter.id,
        title: getEncounterTitle(contextEncounter),
        status: contextEncounter.status || null,
        dateRange: formatEncounterDateRange(contextEncounter),
      } : null,
      latestVitals: recentVitals.slice(0, 6),
      medications: medications.slice(0, 4).map((medication, index) => ({
        id: medication.id || medication.medication_id || `${medication.name || medication.medication_name || 'med'}-${index}`,
        name: medication.name || medication.medication_name || medication.drug_name || 'Medication',
        detail: compactMedicationDetail(medication),
      })),
      labs: labResults.slice(0, 4).map((lab, index) => ({
        id: lab.id || `${lab.name || 'lab'}-${lab.timestamp || index}`,
        name: lab.name,
        ordered_definition: lab.ordered_definition,
        detail: compactLabDetail(lab),
        flag: lab.abnormal_direction || (lab.is_abnormal ? 'abnormal' : null),
      })),
      recentNotes,
      lastUpdated: timelineEntries[0] ? getEntryTimestamp(timelineEntries[0]) : null,
    };
  }, [
    activeEncounter,
    chartContextEncounter,
    isAllVisitsScope,
    labResults,
    medications,
    patientName,
    recentVitals,
    timelineEntries,
    totalCount,
  ]);

  return {
    filteredEntries: timelineEntries,
    groupedByEncounter,
    mobileWorkspaceContext,
    totalCount,
  };
}
