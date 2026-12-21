import { useState } from 'react';

// The chart may change visits while a form stays open. Remember only the
// opening identifiers, never the encounter itself or any access decision.
const selectedVisit = new Set([
  'admissionMove', 'admissionAdvisory', 'configuredCharts', 'consultation',
  'fluids', 'handover', 'medicationCourses', 'noteTemplatePreview', 'trends', 'vitals',
]);
const currentVisit = new Set(['prescription', 'labs']);
const admissionOf = encounter => encounter?.admission_id || encounter?.admission?.id || null;

export function useChronicleWorkspaceVisit({
  activeWorkspace, medicalSummary, encounters, patientId, ready, chartContextEncounter,
  chartContextAdmissionId, isAllVisitsScope, writableEncounter, activeAdmissionId,
}) {
  const current = currentVisit.has(activeWorkspace);
  const selected = selectedVisit.has(activeWorkspace) || (activeWorkspace === 'note' && medicalSummary);
  const workspace = current || selected ? activeWorkspace : null;
  const [opening, setOpening] = useState(null);
  const chart = { chartContextEncounter, chartContextAdmissionId, isAllVisitsScope };

  // A route can request a workspace before the authorized startup arrives.
  // Capture on its first usable render, before any child form can be mounted.
  let scope = opening;
  if ((opening?.workspace ?? null) !== workspace) {
    const target = current ? writableEncounter : chartContextEncounter;
    scope = workspace && ready ? {
      workspace, patientId, encounterId: target?.id ?? null, admissionId: admissionOf(target),
      visitId: target?.visit_id ?? null, allHistory: !current && isAllVisitsScope,
      fallbackAdmission: activeAdmissionId,
    } : null;
    if (scope !== opening) setOpening(scope);
  }

  if (!workspace) return chart;
  const blocked = { chartContextEncounter: null, chartContextAdmissionId: null,
    isAllVisitsScope: false, blockedWorkspace: workspace };
  if (!scope || !ready || scope.patientId !== patientId) return blocked;

  if (current) {
    if (activeAdmissionId !== scope.admissionId || (writableEncounter?.id ?? null) !== scope.encounterId
      || admissionOf(writableEncounter) !== scope.admissionId) return blocked;
    return chart;
  }

  const encounter = scope.encounterId
    ? encounters.find(row => row.id === scope.encounterId) : null;
  const vitalsFallback = workspace === 'vitals' && scope.allHistory;
  if (workspace === 'vitals' && encounter && (encounter.status !== 'in-progress'
    || encounter.ended_at || encounter.admission?.discharged_at)) return blocked;
  const handoverFallback = workspace === 'handover' && !scope.admissionId
    && (encounter?.encounter_type || encounter?.type) !== 'outpatient';
  if ((scope.encounterId && !encounter) || encounter?.admission_link_ambiguous
    || (encounter?.patient_id && encounter.patient_id !== patientId)
    || admissionOf(encounter) !== scope.admissionId
    || (encounter?.visit_id ?? null) !== scope.visitId
    || (vitalsFallback && admissionOf(writableEncounter) !== scope.fallbackAdmission)
    || ((handoverFallback || vitalsFallback) && scope.fallbackAdmission !== activeAdmissionId)) {
    return blocked;
  }
  return { chartContextEncounter: encounter || null, chartContextAdmissionId: scope.admissionId,
    isAllVisitsScope: scope.allHistory };
}
