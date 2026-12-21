import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { laboratoryApi } from '@/features/laboratory/api';
import { labKeys } from '@/features/laboratory/hooks';
import { drugSafetyKeys } from '@/hooks/useDrugSafetyQueries';
import { immutableMetadataQueryOptions } from '@/lib/react-query';
import { drugSafetyApi } from '@/shared/api/drugSafety';

export const chronicleWorkspaceIds = Object.freeze([
  'copilot',
  'note',
  'noteTemplatePreview',
  'vitals',
  'configuredCharts',
  'prescription',
  'labs',
  'referral',
  'referralResponse',
  'patientConsent',
  'crossFacility',
  'receiveRecord',
  'medicationHistory',
  'treatmentSheet',
  'medicationCourses',
  'fluids',
  'handover',
  'admissionAdvisory',
  'admissionMove',
  'trends',
  'insurance',
  'consultation',
  'discharge',
]);

export const chronicleWorkspaceLoaders = Object.freeze({
  copilot: () => import('@/features/patients/components/ChronicleCopilotSlideOver'),
  noteTemplatePreview: () => import('@/features/clinical-notes/components/NoteTemplatePreviewWorkspace'),
  note: () => import('@/components/chronicle/AddNoteSlideOver'),
  vitals: () => import('@/components/chronicle/AddVitalsSlideOver'),
  configuredCharts: () => import('@/features/charts/configured/ConfiguredChartPanel'),
  prescription: () => import('@/components/chronicle/AddPrescriptionSlideOver'),
  labs: () => import('@/components/laboratory/LabOrderForm'),
  referral: () => import('@/components/referrals/ReferralForm'),
  referralResponse: () => import('@/features/referrals/response/components/ReferralResponsePanel'),
  patientConsent: () => import('@/features/patients/consent/PatientConsentPanel'),
  crossFacility: () => import('@/components/consent/CrossFacilitySharePanel'),
  receiveRecord: () => import('@/components/interop/ReceiveRecordPanel'),
  medicationHistory: () => import('@/components/chronicle/MedicationHistorySlideOver'),
  treatmentSheet: () => import('@/components/chronicle/TreatmentSheetSlideOver'),
  medicationCourses: () => import('@/features/nursing/treatment/TreatmentCoursesPanel'),
  fluids: () => import('@/components/chronicle/AddFluidBalanceSlideOver'),
  handover: () => import('@/features/nursing/handover/PatientHandoverPanel'),
  admissionAdvisory: () => import('@/features/admissions/advisory/AdmissionAdvisoryPanel'),
  admissionMove: () => import('@/features/admissions/moves/AdmissionMovePanel'),
  trends: () => import('@/components/chronicle/TrendReviewSlideOver'),
  insurance: () => import('@/components/chronicle/PatientInsuranceSlideOver'),
  consultation: () => import('@/components/chronicle/ConsultationSlideOver'),
  discharge: () => import('@/components/chronicle/DischargeSlideOver'),
});

export function isChronicleWorkspace(workspaceId) {
  return chronicleWorkspaceIds.includes(workspaceId);
}

export function getChronicleAdmissionReference(patient, overrideAdmissionId = null) {
  const admissionId = overrideAdmissionId
    || patient?.local_data?.current_admission_id
    || patient?.current_admission_id
    || null;

  return admissionId ? { id: String(admissionId) } : null;
}

export function prefetchChronicleWorkspaceResources(
  workspaceId,
  { patientLocalId, queryClient, loaders = chronicleWorkspaceLoaders } = {},
) {
  if (!isChronicleWorkspace(workspaceId)) return;
  const loadWorkspace = loaders?.[workspaceId];
  if (typeof loadWorkspace === 'function') {
    loadWorkspace();
  }

  if (!queryClient) {
    return;
  }

  if (workspaceId === 'prescription' && patientLocalId) {
    void queryClient.prefetchQuery({
      queryKey: drugSafetyKeys.patientAllergies(patientLocalId),
      queryFn: ({ signal }) => drugSafetyApi.getPatientAllergies(patientLocalId, { signal }),
      staleTime: 60 * 1000,
    });
    return;
  }

  if (workspaceId === 'labs') {
    void queryClient.prefetchQuery({
      queryKey: labKeys.testsList({}),
      queryFn: ({ signal }) => laboratoryApi.getLabTests({}, { signal }),
      ...immutableMetadataQueryOptions(),
    });
    void queryClient.prefetchQuery({
      queryKey: labKeys.panelsList({}),
      queryFn: ({ signal }) => laboratoryApi.getLabPanels({}, { signal }),
      ...immutableMetadataQueryOptions(),
    });
    return;
  }

  if (workspaceId === 'trends') {
    return;
  }
}

function panelIdentity(patient, patientId) {
  const local = patient?.local_data;
  if (!patientId || (local?.id || patient?.id) !== patientId || (patient?.id && patient.id !== patientId)) return {};
  return {
    patientName: patient.name || patient.display_name || local?.name,
    patientCode: local?.medical_record_number || patient.medical_record_number || patient.mrn,
  };
}

export function buildChronicleWorkspaceProps(workspaceId, context) {
  if (!isChronicleWorkspace(workspaceId) || !context) {
    return null;
  }

  const {
    patientId,
    patient,
    activeEncounter,
    selectedEncounterId,
    selectedAdmissionId,
    // Older note hosts supply one explicit destination. Chronicle always
    // supplies its independently checked target, including an explicit null.
    writableEncounter = workspaceId === 'note' ? context.selectedEncounter : null,
    writableAdmissionId = workspaceId === 'note' ? selectedAdmissionId : null,
    writableWardId = context.selectedWardId,
    chronicleAllHistory,
    initialTrendTab,
    patientIdentityId,
    referralId,
    copilotPatientName,
    copyForwardData,
    editNoteData,
    noteDraft,
    requestedDischargeAdmissionId,
    requestedTreatmentSheetAdmissionId,
    onClose,
    onNoteCreated,
    onVitalsRecorded,
    onPrescriptionCreated,
    onLabOrderCreated,
    onReferralCreated,
    onFluidRecorded,
    onConsultationCompleted,
    onDischargeCompleted,
  } = context;

  switch (workspaceId) {
    case 'configuredCharts': {
      const current = !chronicleAllHistory && Boolean(selectedEncounterId || selectedAdmissionId)
        && (!selectedEncounterId || selectedEncounterId === writableEncounter?.id)
        && (!selectedAdmissionId || selectedAdmissionId === writableAdmissionId);
      return {
        open: true, onClose, patientId, ...panelIdentity(patient, patientId),
        encounterId: selectedEncounterId, admissionId: selectedAdmissionId,
        allHistory: chronicleAllHistory === true, canManage: context.clinicalPermissions?.can_add_note === true,
        workspaceReturnFocus: context.workspaceReturnFocus, workspaceFocusCycle: context.workspaceFocusCycle,
        monitoring: {
          current, visitId: context.selectedEncounter?.visit_id, clinicalPermissions: context.clinicalPermissions,
          wardId: selectedAdmissionId ? context.selectedWardId || (current && context.writableWardId) || null : null,
          nurse: ['nurse', 'head_nurse', 'nurse_practitioner'].includes(context.userType),
          ward: context.selectedEncounter?.admission?.ward_name || context.selectedEncounter?.ward_name || patient?.ward_name,
          onVitals: current && context.clinicalPermissions?.can_record_vitals ? context.onMonitorVitals : null,
          onFluids: context.onMonitorFluids, onTrends: context.onMonitorTrends,
          onSaved: context.onMonitorSaved, access: context.chartAccess,
        },
      };
    }
    case 'admissionMove':
      return { open: true, onClose, patient, selectedAdmissionId: selectedAdmissionId || null, requestedAdmissionId: context.requestedMoveAdmissionId || null, allHistory: chronicleAllHistory === true, placementRevision: !context.requestedMoveAdmissionId || context.requestedMoveAdmissionId === selectedAdmissionId ? context.selectedPlacementRevision ?? null : null, onMoved: context.onAdmissionMoved };
    case 'copilot':
      return {
        open: true,
        onClose,
        patientId,
        encounterId: activeEncounter?.id || null,
        patientName: copilotPatientName,
      };
    case 'referralResponse':
      return { open: true, onClose, patient, requestedReferralId: context.requestedReferralId || null };
    case 'noteTemplatePreview':
      return { open: true, onClose, patient, admissionId: selectedAdmissionId || null, encounter: context.selectedEncounter || null };
    case 'note': {
      const ordinary = isRustV2ApiMode() && !noteDraft?.medicalSummaryCase;
      return {
        open: true,
        admissionId: (ordinary ? writableAdmissionId : selectedAdmissionId) || null,
        wardId: (ordinary ? writableWardId : context.selectedWardId) || null,
        onClose,
        patient,
        encounter: isRustV2ApiMode() ? (ordinary ? writableEncounter : context.selectedEncounter) || null : activeEncounter,
        onNoteCreated,
        initialTemplate: editNoteData?.template || copyForwardData?.template,
        initialData: editNoteData?.data || copyForwardData?.data,
        noteDraftOverrides: noteDraft,
        noteChart: context.noteChart && { ...context.noteChart, orderOpen: Boolean(context.noteOrder) },
        noteGuard: context.noteGuard,
        editNoteId: editNoteData?.noteId,
      };
    }
    case 'vitals':
      return {
        open: true,
        onClose,
        patient,
        // Observation entry follows the selected admission. Only all-history
        // has no explicit selection and may use the current writable visit.
        encounter: isRustV2ApiMode() ? (chronicleAllHistory ? writableEncounter : context.selectedEncounter) : activeEncounter,
        admissionId: isRustV2ApiMode() ? (chronicleAllHistory ? writableAdmissionId : selectedAdmissionId) || null
          : getChronicleAdmissionReference(patient, selectedAdmissionId)?.id || null,
        onVitalsRecorded,
      };
    case 'prescription':
      return {
        open: true,
        onClose,
        patient,
        encounter: isRustV2ApiMode() ? writableEncounter : activeEncounter,
        onPrescriptionCreated,
      };
    case 'labs':
      return {
        open: true,
        onClose,
        patient,
        encounter: isRustV2ApiMode() ? writableEncounter || null : activeEncounter,
        onOrderCreated: onLabOrderCreated,
      };
    case 'referral':
      return {
        open: true,
        onClose,
        patient,
        encounter: activeEncounter,
        onReferralCreated,
      };
    case 'patientConsent':
      return {
        open: true,
        onClose,
        patientId,
        ...panelIdentity(patient, patientId),
        workspaceReturnFocus: context.workspaceReturnFocus,
        workspaceFocusCycle: context.workspaceFocusCycle,
      };
    case 'crossFacility':
      return {
        open: true,
        onClose,
        patient,
        patientIdentityId,
      };
    case 'receiveRecord':
      return {
        open: true,
        onClose,
        patient,
      };
    case 'medicationHistory':
      return {
        open: true,
        onClose,
        patient,
      };
    case 'treatmentSheet':
      return {
        open: true,
        onClose,
        patient,
        admission: getChronicleAdmissionReference(patient, requestedTreatmentSheetAdmissionId),
      };
    case 'medicationCourses':
      return { open: true, onClose, patient, clinicalPermissions: context.clinicalPermissions, selectedAdmissionId: chronicleAllHistory ? null : selectedAdmissionId || null, allHistory: chronicleAllHistory === true, onReviewPrescriptions: context.onReviewPrescriptions, onReviewMar: context.onReviewSelectedAdmissionMar };
    case 'fluids':
      return {
        open: true,
        onClose,
        patient,
        admission: isRustV2ApiMode() ? (!chronicleAllHistory && selectedAdmissionId ? { id: String(selectedAdmissionId) } : null) : getChronicleAdmissionReference(patient),
        allowEntry: isRustV2ApiMode() ? !chronicleAllHistory && Boolean(selectedAdmissionId) : Boolean(activeEncounter?.id || getChronicleAdmissionReference(patient)),
        patientHistory: isRustV2ApiMode() && chronicleAllHistory === true,
        clinicalPermissions: context.clinicalPermissions,
        onFluidRecorded,
      };
    case 'admissionAdvisory':
      return { open: true, onClose, patient, clinicalPermissions: context.clinicalPermissions, selectedAdmissionId: chronicleAllHistory ? null : selectedAdmissionId || null, allHistory: chronicleAllHistory === true, requestedCaseId: context.requestedAdvisoryCaseId || null, requestedTaskId: context.requestedAdvisoryId || null };
    case 'handover': {
      const selected = context.selectedEncounter;
      const selectedOutpatient = !chronicleAllHistory && !selectedAdmissionId
        && selected?.id && selected.id === selectedEncounterId
        && (selected.encounter_type || selected.type) === 'outpatient';
      const outpatient = selectedOutpatient && selected.visit_id
        ? { visitId: selected.visit_id, encounterId: selected.id, active: selected.status === 'in-progress' || selected.status === 'in_progress', startedAt: selected.started_at || selected.start_time || null }
        : null;
      return {
        open: true, onClose, patient, outpatient, outpatientUnavailable: Boolean(selectedOutpatient && !outpatient),
        admission: selectedOutpatient ? null : getChronicleAdmissionReference(patient, selectedAdmissionId),
        clinicalPermissions: context.clinicalPermissions,
      };
    }
    case 'trends':
      return {
        open: true,
        onClose,
        patient,
        encounterId: selectedEncounterId || null,
        admissionId: selectedAdmissionId || null,
        allHistory: chronicleAllHistory,
        initialTab: initialTrendTab || 'vitals',
        clinicalPermissions: context.clinicalPermissions,
      };
    case 'insurance':
      return {
        open: true,
        onClose,
        patient,
      };
    case 'consultation':
      return {
        open: true,
        onClose,
        patient,
        encounterId: isRustV2ApiMode() ? context.selectedEncounter?.id || null : activeEncounter?.id || null,
        selectedEncounter: isRustV2ApiMode() ? context.selectedEncounter || null : activeEncounter,
        allHistory: chronicleAllHistory === true,
        referralId: context.requestedReferralId || referralId || null,
        requestedReferralId: context.requestedReferralId || referralId || null,
        onResponse: context.onConsultationResponse,
        onNoteCreated,
        onComplete: onConsultationCompleted,
      };
    case 'discharge':
      return {
        open: true,
        onClose,
        patient,
        admission: getChronicleAdmissionReference(patient, requestedDischargeAdmissionId),
        onComplete: onDischargeCompleted,
      };
    default:
      return null;
  }
}

const nursingWorkspaces = new Set(['fluids', 'medicationHistory', 'treatmentSheet', 'handover']);
function treatmentSheetMatches(context) {
  const target = context.requestedTreatmentSheetAdmissionId;
  if (!target) return false;
  if (!context.courseAdmissionId) return target === context.writableAdmissionId;
  // Only the internal course viewer can select an older, still authorized admission.
  const encounter = context.selectedEncounter;
  return !context.chronicleAllHistory && target === context.courseAdmissionId
    && target === context.selectedAdmissionId && target === encounter?.admission_id
    && !encounter.admission_link_ambiguous && Boolean(context.patientId)
    && encounter.patient_id === context.patientId;
}

const actionPermissions = { note: 'can_add_note', vitals: 'can_record_vitals', prescription: 'can_prescribe', labs: 'can_order_labs' };
export function canMountChronicleWorkspace(workspaceId, context) {
  if (!isChronicleWorkspace(workspaceId) || context?.blockedWorkspace === workspaceId) return false;
  if (context?.invalidOrderTarget && (workspaceId === 'labs' || workspaceId === 'prescription')) return false;
  if (workspaceId === 'patientConsent') return isRustV2ApiMode() && context?.canUsePatientConsent === true;
  if (workspaceId === 'configuredCharts' && !isRustV2ApiMode()) return false;
  if (!isRustV2ApiMode() || workspaceId === 'insurance') return true;
  if (workspaceId === 'crossFacility' || workspaceId === 'receiveRecord') return false;
  if (workspaceId === 'trends' && (!context?.initialTrendTab || context.initialTrendTab === 'vitals')) return true;
  if ((nursingWorkspaces.has(workspaceId) || (workspaceId === 'trends' && context?.initialTrendTab === 'fluids'))
    && context?.canViewNursingClinical !== true) return false;
  if (workspaceId === 'treatmentSheet' && !treatmentSheetMatches(context)) return false;
  const proof = context?.clinicalPermissions;
  return proof?.can_view_full_clinical === true && (!actionPermissions[workspaceId] || proof[actionPermissions[workspaceId]] === true);
}
