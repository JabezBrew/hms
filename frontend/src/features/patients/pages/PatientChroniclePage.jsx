/* oxlint-disable react-doctor/prefer-useReducer -- These components keep independent UI states; a reducer would add dispatch indirection without a shared transition invariant. */
import { useState, useMemo, useCallback, useEffect, useSyncExternalStore, lazy, Suspense } from "react";
import { useParams, useNavigate, useLocation } from "react-router-dom";
import { useAuth } from "@/lib/auth";
import { useQueryClient } from "@tanstack/react-query";
import { ChronicleAccessDeniedState } from "@/features/patients/chronicle/ChronicleAccessDeniedState";
import { ChronicleErrorState } from "@/features/patients/chronicle/ChronicleErrorState";
import { ChronicleLoadingState } from "@/features/patients/chronicle/ChronicleLoadingState";
import { PatientChroniclePageContent } from "@/features/patients/chronicle/PatientChroniclePageContent";
import { useChronicleBreakGlassAccess } from "@/features/patients/chronicle/useChronicleBreakGlassAccess";
import { useChronicleOnboardingEvents } from "@/features/patients/chronicle/useChronicleOnboardingEvents";
import { useChroniclePatientRecord } from "@/features/patients/chronicle/useChroniclePatientRecord";
import { useChronicleRouteState } from "@/features/patients/chronicle/useChronicleRouteState";
import { useChronicleSidebarData } from "@/features/patients/chronicle/useChronicleSidebarData";
import { useChronicleTimelineData } from "@/features/patients/chronicle/useChronicleTimelineData";
import { useChronicleTimelineExpansion } from "@/features/patients/chronicle/useChronicleTimelineExpansion";
import {
  formatEncounterScopeLabel,
  useChronicleTimelineState,
  useChronicleTimelineViewModel,
} from "@/features/patients/chronicle/useChronicleTimelineViewModel";
import { useChronicleVisitScope } from "@/features/patients/chronicle/useChronicleVisitScope";
import { useChronicleWorkspaceRouting } from "@/features/patients/chronicle/useChronicleWorkspaceRouting";
import { useChronicleWorkspaceActions } from "@/features/patients/chronicle/useChronicleWorkspaceActions";
import { useSystemCapabilities } from "@/hooks/useSystemQueries";
import { isRustV2ApiMode } from "@/lib/api/v2/runtime";
import { useDebounce } from "@/hooks/use-debounce";

import { authorizationScope } from '@/shared/lib/authorizationScope';
import { getV2ClientScopeKey, subscribeV2ClientScope } from '@/lib/api/v2/client';
import { useRestrictedConsultationEntry } from '@/features/referrals/consultations/hooks/useRestrictedConsultationEntry';
import { clearPatientNoteDrafts } from '@/features/clinical-notes/noteDraftSession';
import { useChronicleWorkspaceVisit } from '../chronicle/useChronicleWorkspaceVisit';
import { chronicleWriteTarget } from '../chronicle/chronicleWriteTarget';
import { userHasCapability } from '@/shared/lib/access';
import { chronicleClinicalPermissions } from '@/features/patients/chronicle/clinicalPermissions';

const ChronicleConsultationPreparation = lazy(() => import('@/features/referrals/consultations/components/ChronicleConsultationPreparation'));

const DISCHARGE_CASE_ROLES = new Set([
  'admin',
  'doctor',
  'nurse',
  'head_nurse',
  'nurse_practitioner',
  'inpatient_doctor',
  'practitioner',
  'physician',
  'billing',
]);

function resolveDischargeCaseAdmissionId({
  activeEncounter,
  patient,
  requestedDischargeAdmissionId,
  rustV2ActiveAdmissionId,
}) {
  return requestedDischargeAdmissionId
    || patient?.local_data?.current_admission_id
    || patient?.current_admission_id
    || rustV2ActiveAdmissionId
    || activeEncounter?.admission_id
    || null;
}

function resolveWardBoardWardId({ chronicleActiveAdmission, patient }) {
  if (chronicleActiveAdmission && typeof chronicleActiveAdmission === 'object') {
    const admissionWard = chronicleActiveAdmission.ward;
    return chronicleActiveAdmission.ward_id
      || (typeof admissionWard === 'object' ? admissionWard?.id : admissionWard)
      || null;
  }

  return patient?.local_data?.current_ward_id
    || patient?.current_ward_id
    || patient?.active_admission?.ward_id
    || patient?.local_data?.active_admission?.ward_id
    || null;
}

function useChronicleWardBoardAccess({
  chronicleActiveAdmission,
  deploymentCapabilities,
  id,
  navigate,
  patient,
  patientLocalId,
  rustV2ActiveAdmissionId,
}) {
  const enabledFeatures = deploymentCapabilities?.features;
  const hasWardBoardContext = Boolean(
    patient?.local_data?.current_admission_id
    || patient?.current_admission_id
    || rustV2ActiveAdmissionId
    || chronicleActiveAdmission
  );
  const canOpenWardBoard = hasWardBoardContext
    && enabledFeatures?.ward_task_board === true
    && enabledFeatures?.patient_chronicle === true
    && enabledFeatures?.wards === true
    && enabledFeatures?.inpatient_admissions === true
    && enabledFeatures?.nursing_workflows === true;
  const wardBoardHref = useMemo(() => {
    const boardPatientId = patientLocalId || id;
    const wardBoardWardId = resolveWardBoardWardId({ chronicleActiveAdmission, patient });
    const basePath = wardBoardWardId ? `/wards/${wardBoardWardId}/board` : '/ward-board';
    return boardPatientId
      ? `${basePath}?patient=${encodeURIComponent(boardPatientId)}`
      : basePath;
  }, [chronicleActiveAdmission, id, patient, patientLocalId]);
  const handleOpenWardBoard = useCallback(() => {
    navigate(wardBoardHref);
  }, [navigate, wardBoardHref]);

  return {
    canOpenWardBoard,
    handleOpenWardBoard,
  };
}

function usePatientChroniclePageModel(defaultAction) {
  const { id } = useParams();
  const navigate = useNavigate();
  const { pathname, search, state } = useLocation();
  const { user, login, reauthenticate, loading: authLoading } = useAuth();
  const { data: deploymentCapabilities } = useSystemCapabilities({ enabled: !authLoading });
  const queryClient = useQueryClient();
  const [activeFilter, setActiveFilter] = useState('all');
  const [searchInput, setSearchInput] = useState('');
  const rustV2Mode = isRustV2ApiMode();
  const canUseStandaloneClinicalWorkflows = !rustV2Mode;
  const canUseAiAssistant = !rustV2Mode;

  const {
    activeEncounter,
    areEncountersLoading,
    canFetchClinical,
    chronicleActiveAdmission,
    chronicleContext,
    contextError,
    encounters,
    error,
    hasClinicalAccess,
    isContextLoading,
    isLoading,
    pageMeta,
    patient,
    patientForChronicle,
    patientIdentityId,
    patientInsurance,
    patientLocalId,
    patientName,
    refetchContext,
    refetchEncounters,
    refetchPatient,
    refetchStartup,
    rustV2ActiveAdmissionId,
    startupError,
  } = useChroniclePatientRecord({ id, rustV2Mode });
  const clinicalPermissions = useMemo(() => chronicleClinicalPermissions(chronicleContext, rustV2Mode), [chronicleContext, rustV2Mode]);
  const currentEncounter = rustV2Mode
    ? chronicleWriteTarget(patientLocalId, activeEncounter, chronicleContext?.active_admission)
    : null;
  const nursing = !rustV2Mode || (userHasCapability(user, 'nursing.task.manage')
    && Array.isArray(user?.accessContext?.features) && user.accessContext.features.includes('nursing'));
  const canViewNursingClinical = clinicalPermissions.can_view_full_clinical && nursing && (!rustV2Mode
    || (Array.isArray(user?.accessContext?.patient_visibility) && user.accessContext.patient_visibility.includes('full_clinical')));
  const {
    clearQueryParams,
    openChronicleWorkspace,
    prefetchActionResources,
    slideOvers,
    workspaceOptions,
  } = useChronicleWorkspaceRouting({
    chronicleWardPage: state?.chronicleWardPage,
    id,
    navigate,
    patientLocalId,
    pathname,
    queryClient,
    search,
  });

  const {
    referralIdParam,
    requestedDischargeAdmissionId,
    requestedTreatmentSheetAdmissionId,
    setRequestedDischargeAdmissionId,
    setRequestedTreatmentSheetAdmissionId,
    visitParam,
  } = useChronicleRouteState({
    canViewNursingClinical,
    currentTreatmentAdmissionId: currentEncounter?.admission_id,
    awaitingStartup: rustV2Mode && isLoading,
    canUseStandaloneClinicalWorkflows,
    clearQueryParams,
    defaultAction,
    id,
    openChronicleWorkspace,
    patient,
    search,
  });

  // A ward row identifies an admission, not necessarily the most recent
  // encounter. Resolve it only from this mount's authorized startup response.
  const wardAdmission = rustV2Mode ? new URLSearchParams(search).get('wardAdmission') : null;
  const wardVisit = wardAdmission && wardAdmission === rustV2ActiveAdmissionId
    && chronicleActiveAdmission.patient_id === patientLocalId
    && encounters.find(encounter => encounter.id === chronicleActiveAdmission.encounter_id
      && encounter.patient_id === patientLocalId && encounter.admission_id === wardAdmission
      && !encounter.admission_link_ambiguous && encounter.status === 'in-progress');
  const wardMismatch = Boolean(wardAdmission && chronicleContext && !wardVisit);
  const debouncedSearch = useDebounce(searchInput, 300);

  const isAnySlideOverOpen = slideOvers.activeSlideOver !== null;

  const canViewDischargeCase = !rustV2Mode && DISCHARGE_CASE_ROLES.has(user?.user_type);
  const {
    canOpenWardBoard,
    handleOpenWardBoard,
  } = useChronicleWardBoardAccess({
    chronicleActiveAdmission,
    deploymentCapabilities,
    id,
    navigate,
    patient,
    patientLocalId,
    rustV2ActiveAdmissionId,
  });

  const {
    chartContextAdmissionId,
    chartContextEncounter,
    chronicleVisitState,
    handleViewAllHistory,
    handleViewCurrentVisit,
    handleVisitScopeChange,
    isAllVisitsScope,
    isVisitScopePending,
    resolvedVisitScope,
    selectedEncounter,
    selectedEncounterId,
    visitScopeRedirectSearch,
    visitScopeOptions,
  } = useChronicleVisitScope({
    navigationState: state,
    activeEncounter,
    activeEncounterId: chronicleContext?.active_encounter?.id,
    areEncountersLoading,
    canFetchClinical,
    encounters,
    formatEncounterScopeLabel,
    navigate,
    pathname,
    rustV2ActiveAdmissionId,
    search,
    visitParam: wardVisit?.id || visitParam,
  });

  useEffect(() => {
    if (wardVisit) {
      const params = new URLSearchParams(search);
      params.delete('wardAdmission');
      params.set('visit', wardVisit.id);
      navigate({ pathname, search: params.toString() }, { replace: true, state });
      return;
    }
    if (wardAdmission || !visitScopeRedirectSearch) {
      return;
    }

    navigate({ pathname, search: visitScopeRedirectSearch }, { replace: true, state });
  }, [navigate, pathname, search, state, visitScopeRedirectSearch, wardAdmission, wardVisit]);

  useChronicleOnboardingEvents({
    activeFilter,
    hasClinicalAccess,
    patientLocalId,
  });

  const {
    allergies,
    copilotPatientName,
    labResults,
    medications,
    problemSummaries,
    recentVitals,
  } = useChronicleSidebarData({ chronicleContext, patient });

  const {
    fetchNextPage,
    hasNextPage,
    invalidateTimeline,
    isFetchingNextPage,
    isTimelineLoading,
    loadMoreRef,
    refetchTimeline,
    timelineDisplayData,
    timelineError,
  } = useChronicleTimelineData({
    activeFilter,
    canFetchClinical,
    chronicleContext,
    debouncedSearch,
    patientId: id,
    resolvedVisitScope,
    rustV2Mode,
    selectedEncounterId,
  });

  const {
    filteredEntries,
    groupedByEncounter,
    mobileWorkspaceContext,
    totalCount,
  } = useChronicleTimelineViewModel({
    debouncedSearch,
    activeEncounter,
    activeFilter,
    chartContextEncounter,
    encounters,
    isAllVisitsScope,
    labResults,
    medications,
    patientName,
    recentVitals,
    timelineDisplayData,
  });

  const timelineExpansion = useChronicleTimelineExpansion({
    activeFilter,
    debouncedSearch,
    filteredEntries,
    patientId: id,
    resolvedVisitScope,
  });

  const writableEncounter = rustV2Mode ? currentEncounter : chartContextEncounter;
  const writableAdmissionId = rustV2Mode ? writableEncounter?.admission_id ?? null : chartContextAdmissionId;
  const onNoteAccessDenied = useCallback(() => {
    clearPatientNoteDrafts(patientLocalId);
    void refetchStartup();
  }, [patientLocalId, refetchStartup]);

  const workspaceVisit = useChronicleWorkspaceVisit({
    activeWorkspace: rustV2Mode ? slideOvers.activeSlideOver : null,
    medicalSummary: Boolean(workspaceOptions?.noteDraft?.medicalSummaryCase),
    ready: hasClinicalAccess && !areEncountersLoading,
    patientId: patientLocalId,
    encounters,
    chartContextEncounter,
    chartContextAdmissionId,
    isAllVisitsScope,
    writableEncounter,
    activeAdmissionId: rustV2ActiveAdmissionId,
  });
  const workspaceActions = useChronicleWorkspaceActions({
    ...workspaceVisit,
    userType: user?.user_type,
    startupEncounter: chronicleContext?.active_encounter,
    writableEncounter,
    writableAdmissionId,
    activeEncounter,
    activeFilter,
    canUseAiAssistant,
    canUseStandaloneClinicalWorkflows,
    copilotPatientName,
    id,
    invalidateTimeline,
    mobileWorkspaceContext,
    navigate,
    openChronicleWorkspace,
    patient,
    patientForChronicle,
    patientIdentityId,
    refetchContext,
    refetchPatient,
    refetchStartup,
    refetchTimeline,
    referralIdParam,
    requestedDischargeAdmissionId,
    requestedTreatmentSheetAdmissionId,
    rustV2ActiveAdmissionId,
    rustV2Mode,
    searchInput,
    selectedEncounterId,
    setRequestedDischargeAdmissionId,
    setRequestedTreatmentSheetAdmissionId,
    slideOvers,
    workspaceOptions,
    clinicalPermissions,
  });

  const dischargeCaseAdmissionId = resolveDischargeCaseAdmissionId({
    activeEncounter,
    patient,
    requestedDischargeAdmissionId,
    rustV2ActiveAdmissionId,
  });

  const handleClearTimelineSearch = useCallback(() => {
    setSearchInput('');
  }, []);
  const handleRetryGate = useCallback(() => {
    refetchPatient();
    refetchContext();
  }, [refetchContext, refetchPatient]);

  const chronicleTimelineState = useChronicleTimelineState({
    hasNextPage,
    isFetchingNextPage,
    isTimelineLoading,
    isVisitScopePending,
  });

  const hasGateError = (contextError && contextError?.status !== 403) || (error && error?.status !== 403);
  const gateError = contextError && contextError?.status !== 403 ? contextError : error;
  const {
    accessDenied,
    breakGlassExpiresAt,
    breakGlassReason,
    breakGlassError,
    breakGlassRefreshError,
    breakGlassUnconfirmed,
    breakGlassStatusError,
    endBreakGlass,
    refreshBreakGlassAccess,
    canRequestBreakGlass,
    isBreakGlassOpen,
    isSubmittingBreakGlass,
    setBreakGlassOpen,
    setBreakGlassReason,
    submitBreakGlass,
  } = useChronicleBreakGlassAccess({
    patient,
    patientId: id,
    isLoading,
    refetchContext,
    refetchEncounters,
    refetchPatient,
    refetchTimeline,
    rustV2Mode,
    startupError,
    user,
    reauthenticate: rustV2Mode ? reauthenticate || login : login,
    accessSource: chronicleContext?.access_source,
  });

  const deniedDraftAccess = rustV2Mode && (
    accessDenied
    || [401, 403].includes(startupError?.status)
    || [401, 403].includes(timelineError?.status)
    || (chronicleContext && (!hasClinicalAccess || !clinicalPermissions.can_add_note))
  );
  useEffect(() => {
    if (deniedDraftAccess) clearPatientNoteDrafts(patientLocalId);
  }, [deniedDraftAccess, patientLocalId]);

  const consultationPreparationEnabled = useRestrictedConsultationEntry({ accessDenied, rustV2Mode, activeWorkspace: slideOvers.activeSlideOver, workspaceOptions });
  return {
    accessDenied,
    consultationPreparation: {
      enabled: consultationPreparationEnabled,
      patientId: id,
      clinicalPermissions,
      preparationOnly: !hasClinicalAccess || !clinicalPermissions.can_view_full_clinical,
      open: slideOvers.activeSlideOver === 'consultation',
      requestedReferralId: workspaceOptions?.referralId || null,
      selectedEncounter: hasClinicalAccess ? workspaceVisit.chartContextEncounter : null,
      allHistory: !hasClinicalAccess || workspaceVisit.isAllVisitsScope,
      onClose: slideOvers.close,
      onRecorded: refetchStartup,
      onResponse: workspaceActions.workspaceContext.onConsultationResponse,
      onNoteCreated: workspaceActions.workspaceContext.onNoteCreated,
    },
    accessDeniedProps: {
      breakGlassExpiresAt,
      breakGlassReason,
      breakGlassError,
      breakGlassRefreshError,
      breakGlassUnconfirmed,
      breakGlassStatusError,
      canRequestBreakGlass,
      isBreakGlassOpen,
      isSubmitting: isSubmittingBreakGlass,
      patientVisibility: user?.accessContext?.patient_visibility,
      patient,
      patientName,
      rustV2Mode,
      onBreakGlassOpenChange: setBreakGlassOpen,
      onBreakGlassReasonChange: setBreakGlassReason,
      onBreakGlassSubmit: submitBreakGlass,
      onBreakGlassEnd: endBreakGlass,
      onBreakGlassRefresh: refreshBreakGlassAccess,
    },
    contentProps: {
      externallyHostedConsultation: consultationPreparationEnabled,
      emergencyAccess: rustV2Mode && canRequestBreakGlass ? {
        expiresAt: breakGlassExpiresAt,
        error: breakGlassError,
        refreshError: breakGlassRefreshError,
        unconfirmed: breakGlassUnconfirmed,
        statusError: breakGlassStatusError,
        busy: isSubmittingBreakGlass,
        onEnd: endBreakGlass,
        onRefresh: refreshBreakGlassAccess,
      } : null,
      activeEncounter,
      activeFilter,
      allergies,
      chronicleActiveAdmission,
      chronicleContext,
      chronicleTimelineState,
      dischargeState: { canViewDischargeCase, dischargeCaseAdmissionId },
      onNoteAccessDenied,
      fetchNextPage,
      filteredEntries,
      groupedByEncounter,
      handleClearTimelineSearch,
      handleOpenWardBoard,
      handleViewAllHistory,
      handleViewCurrentVisit,
      handleVisitScopeChange,
      isAnySlideOverOpen,
      labResults,
      loadMoreRef,
      medications,
      modeState: {
        canViewNursingClinical,
        nursing,
        canOpenWardBoard,
        canUseAiAssistant,
        canUseStandaloneClinicalWorkflows,
        rustV2Mode,
      },
      pageMeta,
      patientForChronicle,
      patientId: id,
      patientInsurance,
      patientLocalId,
      prefetchActionResources,
      problemSummaries,
      recentVitals,
      refetchTimeline,
      timelineError,
      searchInput,
      selectedEncounter,
      setActiveFilter,
      setSearchInput,
      slideOvers,
      timelineExpansion,
      totalCount,
      user,
      visitScopeOptions,
      visitState: chronicleVisitState,
      workspaceActions,
    },
    errorProps: {
      gateError: wardMismatch
        ? { message: 'The ward admission and active visit could not be matched. Return to the ward list and select the patient again.' }
        : gateError,
      pageMeta,
      onRetry: handleRetryGate,
    },
    isGateError: hasGateError || wardMismatch,
    isGateLoading: isLoading || isContextLoading || authLoading,
    pageMeta,
  };
}

/**
 * PatientChroniclePage - Magazine-style patient health record view
 *
 * @param {string} defaultAction - Optional action to trigger on mount
 */
const PatientChroniclePageBody = ({ defaultAction }) => {
  const {
    accessDenied,
    accessDeniedProps,
    contentProps,
    consultationPreparation,
    errorProps,
    isGateError,
    isGateLoading,
    pageMeta,
  } = usePatientChroniclePageModel(defaultAction);

  const page = accessDenied ? <ChronicleAccessDeniedState {...accessDeniedProps} />
    : isGateLoading ? <ChronicleLoadingState pageMeta={pageMeta} />
      : isGateError ? <ChronicleErrorState {...errorProps} />
        : <PatientChroniclePageContent {...contentProps} />;
  return <>{page}{consultationPreparation.enabled && <Suspense fallback={null}><ChronicleConsultationPreparation {...consultationPreparation} /></Suspense>}</>;
};

export default function PatientChroniclePage(props) {
  const { user } = useAuth();
  const { id } = useParams();
  const transport = useSyncExternalStore(subscribeV2ClientScope, getV2ClientScopeKey, getV2ClientScopeKey);
  return <PatientChroniclePageBody key={JSON.stringify([id, authorizationScope(user, transport)])} {...props} />;
}
