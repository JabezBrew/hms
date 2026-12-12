import { ChronicleClinicalPermissionsContext, chronicleClinicalPermissions } from './clinicalPermissions';
import { NotePatientContext } from '@/features/clinical-notes/NotePatientContext';
import { patientContext as notePatientContext } from '@/features/clinical-notes/model';
import ClipboardList from 'lucide-react/dist/esm/icons/clipboard-list.js';
import { lazy, Suspense, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { optionalReadAccess } from '@/shared/lib/optionalReadAccess';
import { ChronicleVitalsStrip } from './ChronicleVitalsStrip';
import './chronicle.css';
import PatientIdentityHero from '@/components/chronicle/PatientIdentityHero';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { useAfterInitialPaint } from '@/shared/hooks/useAfterInitialPaint';
import { ChronicleEmergencyAccess } from './ChronicleEmergencyAccess';
import { PrescriptionPatientProvider } from '@/features/pharmacy/prescribing/PrescriptionPatientProvider';
import { userHasCapability } from '@/shared/lib/access';
import { canUseAdmissionAdvisories } from '@/features/admissions/advisory/access';
import { canUseAdmissionMoves } from '@/features/admissions/moves/access';
import { canUseTreatmentCourses } from '@/features/nursing/treatment/access';
import { canUsePatientConsent } from '@/features/patients/consent/access';

const ChronicleWardList = lazy(() => import('./ChronicleWardList'));
const ClinicalSummarySidebar = lazy(() => import('@/components/chronicle/ClinicalSummarySidebar'));
const ChronicleTimelinePanel = lazy(() => import('@/features/patients/chronicle/ChronicleTimelinePanel'));
const ChronicleWorkspaceHost = lazy(() => import('@/features/patients/components/ChronicleWorkspaceHost'));
const DischargeCasePanel = lazy(() => import('@/features/discharge/components/DischargeCasePanel').then((module) => ({
  default: module.DischargeCasePanel,
})));
const NursingRelease = lazy(() => import('@/features/discharge/components/NursingRelease'));
const ProblemListSidebar = lazy(() => import('@/features/problems').then((module) => ({
  default: module.ProblemListSidebar,
})));
const WardRoundMode = lazy(() => import('@/features/patients/chronicle/ward-round/WardRoundMode'));
const EMPTY_PROBLEMS = [];

function useMeasuredElementHeight() {
  const [element, setElement] = useState(null);
  const [height, setHeight] = useState(null);
  const ref = useCallback((node) => {
    setElement(node);
  }, []);

  useLayoutEffect(() => {
    if (!element) {
      return undefined;
    }

    function updateHeight() {
      const nextHeight = Math.ceil(element.getBoundingClientRect().height);
      if (nextHeight <= 0) {
        return;
      }

      setHeight((previousHeight) => (
        previousHeight === nextHeight ? previousHeight : nextHeight
      ));
    }

    updateHeight();
    window.addEventListener('resize', updateHeight);

    if (typeof ResizeObserver === 'undefined') {
      return () => {
        window.removeEventListener('resize', updateHeight);
      };
    }

    const observer = new ResizeObserver(updateHeight);
    observer.observe(element);

    return () => {
      window.removeEventListener('resize', updateHeight);
      observer.disconnect();
    };
  }, [element]);

  return { height, ref };
}

function WardBoardQuickAction({ canOpenWardBoard, onOpenWardBoard }) {
  if (!canOpenWardBoard) {
    return null;
  }

  return (
    <div className="px-4 pt-4 sm:px-6">
      <Button
        variant="outline"
        size="sm"
        onClick={onOpenWardBoard}
        className="font-mono text-xs"
      >
        <ClipboardList className="size-4 mr-2" />
        Open Ward Board
      </Button>
    </div>
  );
}

function ChronicleDischargeClearance({ admissionId, canViewDischargeCase }) {
  if (!canViewDischargeCase || !admissionId) {
    return null;
  }

  return (
    <div className="px-6 pt-6">
      <Suspense fallback={<Skeleton className="h-24 w-full rounded-lg" />}>
        <DischargeCasePanel
          admissionId={admissionId}
          title="Discharge Clearance"
        />
      </Suspense>
    </div>
  );
}

function ChronicleDeferredBodyPlaceholder() {
  return (
    <div className="p-4 sm:p-6">
      <div className="grid gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
        <Skeleton className="hidden h-80 rounded-lg lg:block" />
        <div className="space-y-3">
          <Skeleton className="h-16 rounded-lg" />
          <Skeleton className="h-32 rounded-lg" />
          <Skeleton className="h-32 rounded-lg" />
        </div>
      </div>
    </div>
  );
}

function ChronicleSidebar({
  activeEncounter,
  allergies,
  contentHeight,
  showSummary,
  canViewNursingClinical,
  isAnySlideOverOpen,
  labResults,
  medications,
  patient,
  patientId,
  problems,
  recentVitals,
  rustV2Mode,
  onViewFluidTrends,
  onViewVitalsTrends,
}) {
  const sidebarMaxHeight = contentHeight
    ? `min(calc(100vh - 5rem), ${contentHeight}px)`
    : 'calc(100vh - 5rem)';
  const sidebarBoundaryStyle = { maxHeight: sidebarMaxHeight };

  return (
    <div
      className={cn(
        'lg:sticky lg:top-16 lg:z-10 lg:min-h-0 lg:self-start lg:overflow-hidden',
        rustV2Mode ? 'w-full shrink-0 flex-col lg:w-[clamp(13.5rem,20vw,18rem)]' : 'hidden lg:flex lg:w-80 lg:flex-col',
        rustV2Mode && (showSummary ? 'flex' : 'hidden lg:flex'),
        isAnySlideOverOpen && 'hidden lg:hidden',
      )}
      style={sidebarBoundaryStyle}
    >
      <Suspense fallback={<Skeleton className="h-80 w-full rounded-lg" />}>
        {!rustV2Mode && (
          <div className="w-80 border-r border-border bg-muted/20 p-6">
            <ProblemListSidebar patientId={patientId} />
          </div>
        )}
        <ClinicalSummarySidebar
          patient={patient}
          compact={rustV2Mode}
          problems={rustV2Mode ? problems : EMPTY_PROBLEMS}
          medications={medications}
          allergies={allergies}
          vitals={recentVitals}
          labResults={labResults}
          encounter={activeEncounter}
          onViewVitalsTrends={onViewVitalsTrends}
          onViewFluidTrends={onViewFluidTrends}
          showFluidBalance={!rustV2Mode || canViewNursingClinical}
          style={sidebarBoundaryStyle}
        />
      </Suspense>
    </div>
  );
}

function WardRoundChronicleMode({
  activeEncounter,
  admission,
  chronicleContext,
  labResults,
  latestVitals,
  medications,
  patient,
  patientId,
  onCommitted,
}) {
  return (
    <Suspense fallback={(
      <div className="mx-auto max-w-4xl space-y-4">
        <Skeleton className="h-28 w-full rounded-lg" />
        <Skeleton className="h-64 w-full rounded-lg" />
      </div>
    )}>
      <WardRoundMode
        patientId={patientId}
        patient={patient}
        admission={admission}
        encounter={activeEncounter}
        chronicleContext={chronicleContext}
        latestVitals={latestVitals}
        labResults={labResults}
        medications={medications}
        onCommitted={onCommitted}
      />
    </Suspense>
  );
}

export function PatientChroniclePageContent({
  activeEncounter,
  activeFilter,
  allergies,
  chronicleActiveAdmission,
  chronicleContext,
  chronicleTimelineState,
  dischargeState,
  emergencyAccess,
  encounters,
  fetchNextPage,
  filteredEntries,
  groupedByEncounter,
  handleClearTimelineSearch,
  handleOpenWardBoard,
  handleStartWardRound,
  handleVisitScopeChange,
  handleViewAllHistory,
  handleViewCurrentVisit,
  isAnySlideOverOpen,
  labResults,
  latestVitals,
  loadMoreRef,
  medications,
  pageMeta,
  patientForChronicle,
  patientId,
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
  modeState,
  totalCount,
  user,
  visitScopeOptions,
  visitState,
  workspaceActions,
  externallyHostedConsultation = false,
}) {
  const {
    handleAddNote,
    handlePreviewNoteTemplate,
    handleAskChronicle,
    handleCopyNote,
    handleEditNote,
    handleManageInsurance,
    handleOrderLabs,
    handlePrescribe,
    handlePrintSummary,
    handleReceiveRecord,
    handleRecordFluids,
    handleRecordVitals,
    handleRequestConsult,
    handleScheduleFollowUp,
    handleShareRecord,
    handleStartDischarge,
    handleViewMedicationHistory,
    handleViewTreatmentSheet,
    handlePatientConsent,
    handleViewMedicationCourses,
    handleViewPatientHandover,
    handleViewConfiguredCharts,
    handleViewAdmissionFollowUp,
    handleMoveAdmission,
    handleViewTrends,
    refreshData,
    workspaceContext,
  } = workspaceActions;
  const {
    canOpenWardBoard,
    canUseAiAssistant,
    canUseStandaloneClinicalWorkflows,
    isCopilotSlideOverOpen,
    isWardRoundMode,
    rustV2Mode,
  } = modeState;
  const {
    canViewDischargeCase,
    dischargeCaseAdmissionId,
  } = dischargeState;
  const {
    collapseAll,
    expandAll,
    expandedEncounters,
    expandedNoteIds,
    toggleEncounter,
    toggleNoteExpanded,
  } = timelineExpansion;
  const clinicalPermissions = useMemo(() => chronicleClinicalPermissions(chronicleContext, rustV2Mode), [chronicleContext, rustV2Mode]);
  const fullClinical = clinicalPermissions.can_view_full_clinical;
  const canUseConsent = canUsePatientConsent(user);
  const wardRoundAdmissionId = workspaceContext.chronicleAllHistory ? null : workspaceContext.selectedAdmissionId;
  const currentAdmissionId = chronicleActiveAdmission?.admission_id || chronicleActiveAdmission?.id || chronicleActiveAdmission?.admission_case_id;
  const wardRoundAdmission = wardRoundAdmissionId ? { ...(String(currentAdmissionId) === String(wardRoundAdmissionId) ? chronicleActiveAdmission : {}), id: wardRoundAdmissionId, admission_id: wardRoundAdmissionId } : null;
  const notePatient = useMemo(() => ({ ...notePatientContext(patientForChronicle), id: patientLocalId || patientId, encounterId: rustV2Mode ? workspaceContext.selectedEncounterId || null : selectedEncounter?.id || activeEncounter?.id || null, encounterStatus: workspaceContext.selectedEncounter?.v2_status || workspaceContext.selectedEncounter?.status || null, admissionId: workspaceContext.selectedAdmissionId || null }), [patientForChronicle, patientLocalId, patientId, rustV2Mode, workspaceContext.selectedEncounterId, workspaceContext.selectedAdmissionId, workspaceContext.selectedEncounter?.v2_status, workspaceContext.selectedEncounter?.status, selectedEncounter?.id, activeEncounter?.id]);
  const nursing = !rustV2Mode || (userHasCapability(user, 'nursing.task.manage') && user?.accessContext?.features?.includes('nursing'));
  const contentMeasure = useMeasuredElementHeight();
  const [showSummary, setShowSummary] = useState(false);
  const noteGuard = useRef(null);
  const beforeLeavingChart = () => noteGuard.current?.() ?? true;
  const guarded = action => action && ((...args) => {
    if (beforeLeavingChart()) action(...args);
  });
  const ordinaryNote = rustV2Mode && !workspaceContext.noteDraft?.medicalSummaryCase && !isWardRoundMode;
  const writing = ordinaryNote && slideOvers.activeSlideOver === 'note' && clinicalPermissions.can_add_note;
  const overlay = isAnySlideOverOpen && !writing;
  const wardId = chronicleActiveAdmission?.ward_id;
  const wardList = rustV2Mode && canOpenWardBoard && fullClinical && wardId && !isWardRoundMode
    && optionalReadAccess(user).wardWork;
  const noteChart = ordinaryNote && clinicalPermissions.can_add_note ? {
    recentVitals, labResults, medications, problemSummaries,
    visitLabel: workspaceContext.selectedEncounterId ? workspaceContext.mobileContext?.visitLabel : 'Patient record · no linked visit',
  } : null;
  const showChronicleBody = useAfterInitialPaint({
    minimumDelayMs: 200,
    timeoutMs: 450,
  });

  const chart = (
      <div className={cn('min-w-0 flex-1 overflow-x-clip', rustV2Mode && 'chronicle-record')}>
        {emergencyAccess && <div className="px-4 pt-4 sm:px-6"><ChronicleEmergencyAccess {...emergencyAccess} /></div>}
        {rustV2Mode && !fullClinical && <Alert className="mx-4 mt-4 w-auto sm:mx-6"><AlertDescription>Summary access: medication, vital and laboratory summaries remain available. Full clinical access is required for clinical notes, detailed records and clinical changes.</AlertDescription></Alert>}
        <div data-perf-ready="patient-chronicle">
          <PatientIdentityHero
            compact={rustV2Mode}
            onOpenBoard={rustV2Mode && canOpenWardBoard ? guarded(handleOpenWardBoard) : undefined}
            onOpenCharts={rustV2Mode && fullClinical && userHasCapability(user, 'clinical_documentation.view') ? handleViewConfiguredCharts : undefined}
            patient={patientForChronicle}
            allergies={allergies}
            onActionIntent={rustV2Mode ? undefined : prefetchActionResources}
            onAskChronicle={canUseAiAssistant ? handleAskChronicle : undefined}
            onPreviewNoteTemplate={rustV2Mode && fullClinical && userHasCapability(user, 'clinical_documentation.view') && user?.accessContext?.features?.includes('encounters') && user?.accessContext?.features?.includes('patients') ? handlePreviewNoteTemplate : undefined}
            onAddNote={clinicalPermissions.can_add_note ? handleAddNote : undefined}
            onRecordVitals={clinicalPermissions.can_record_vitals ? handleRecordVitals : undefined}
            onPrescribe={clinicalPermissions.can_prescribe ? handlePrescribe : undefined}
            onOrderLabs={clinicalPermissions.can_order_labs ? handleOrderLabs : undefined}
            onRequestConsult={!rustV2Mode ? handleRequestConsult : undefined}
            onPatientConsent={canUseConsent ? handlePatientConsent : undefined}
            onShareRecord={!rustV2Mode && fullClinical ? handleShareRecord : undefined}
            onReceiveRecord={!rustV2Mode && fullClinical ? handleReceiveRecord : undefined}
            onScheduleFollowUp={handleScheduleFollowUp}
            onViewTreatmentSheet={fullClinical && nursing ? handleViewTreatmentSheet : undefined}
            onViewMedicationCourses={rustV2Mode && canUseTreatmentCourses(user, fullClinical) ? handleViewMedicationCourses : undefined}
            onViewAdmissionFollowUp={rustV2Mode && canUseAdmissionAdvisories(user, fullClinical) ? handleViewAdmissionFollowUp : undefined}
            onMoveAdmission={rustV2Mode && canUseAdmissionMoves(user, fullClinical) ? handleMoveAdmission : undefined}
            onViewPatientHandover={rustV2Mode && fullClinical && userHasCapability(user, 'nursing.task.manage') && user?.accessContext?.features?.includes('nursing') ? handleViewPatientHandover : undefined}
            onViewMedicationHistory={fullClinical && nursing ? handleViewMedicationHistory : undefined}
            onRecordFluids={fullClinical && nursing ? handleRecordFluids : undefined}
            onStartWardRound={fullClinical && (!rustV2Mode || !isWardRoundMode) ? guarded(() => {
              if (writing) slideOvers.close();
              handleStartWardRound();
            }) : undefined}
            onStartDischarge={canUseStandaloneClinicalWorkflows ? handleStartDischarge : undefined}
            onManageInsurance={handleManageInsurance}
            onPrintSummary={fullClinical ? handlePrintSummary : undefined}
            insurance={patientInsurance}
            activeAdmission={chronicleActiveAdmission}
          />
        </div>

        {rustV2Mode && <ChronicleVitalsStrip vitals={recentVitals} onViewTrends={nursing ? () => handleViewTrends('vitals') : undefined} />}
        {showChronicleBody ? (
          <>
            <WardBoardQuickAction
              canOpenWardBoard={!rustV2Mode && canOpenWardBoard}
              onOpenWardBoard={handleOpenWardBoard}
            />

            {rustV2Mode && fullClinical && nursing && <Suspense fallback={null}>
              <NursingRelease admission={chronicleContext?.active_admission} patientId={patientLocalId || patientId} />
            </Suspense>}

            <ChronicleDischargeClearance
              admissionId={dischargeCaseAdmissionId}
              canViewDischargeCase={canViewDischargeCase}
            />

            {rustV2Mode && !overlay && (
              <div className="flex items-center gap-1 border-b p-1 lg:hidden" role="group" aria-label="Patient record view">
                <Button type="button" size="sm" variant={showSummary ? 'ghost' : 'secondary'} aria-pressed={!showSummary} onClick={() => setShowSummary(false)}>{isWardRoundMode ? 'Ward round' : 'Chronicle'}</Button>
                <Button type="button" size="sm" variant={showSummary ? 'secondary' : 'ghost'} aria-pressed={showSummary} onClick={() => setShowSummary(true)}>Summary</Button>
              </div>
            )}
            <div className={cn(
              'flex min-w-0 max-w-full overflow-x-clip lg:items-start',
              isCopilotSlideOverOpen
                ? 'lg:mr-[34rem]'
                : overlay && 'lg:mr-[50%]'
            )}>
              <ChronicleSidebar
                activeEncounter={activeEncounter}
                allergies={allergies}
                contentHeight={showSummary ? null : contentMeasure.height}
                canViewNursingClinical={fullClinical && nursing}
                isAnySlideOverOpen={overlay}
                showSummary={showSummary}
                labResults={labResults}
                medications={medications}
                patient={patientForChronicle}
                patientId={patientId}
                problems={problemSummaries}
                recentVitals={recentVitals}
                rustV2Mode={rustV2Mode}
                onViewVitalsTrends={nursing ? () => handleViewTrends('vitals') : undefined}
                onViewFluidTrends={fullClinical && nursing ? () => handleViewTrends('fluids') : undefined}
              />
              <div className={cn('min-w-0 flex-1 p-3 pb-[calc(5rem+env(safe-area-inset-bottom))] sm:p-4',
                showSummary && !overlay && 'hidden lg:block')}>
                <div ref={contentMeasure.ref}>
                  {isWardRoundMode && fullClinical ? (
                    <WardRoundChronicleMode
                      activeEncounter={workspaceContext.selectedEncounter || null}
                      admission={rustV2Mode ? wardRoundAdmission : chronicleActiveAdmission}
                      chronicleContext={chronicleContext}
                      labResults={labResults}
                      latestVitals={latestVitals}
                      medications={medications}
                      patient={patientForChronicle}
                      patientId={patientLocalId || patientId}
                      onCommitted={refreshData}
                    />
                  ) : (
                    <Suspense fallback={(
                      <div className="space-y-3">
                        <Skeleton className="h-16 w-full rounded-lg" />
                        <Skeleton className="h-32 w-full rounded-lg" />
                        <Skeleton className="h-32 w-full rounded-lg" />
                      </div>
                    )}>
                      <PrescriptionPatientProvider patient={patientForChronicle} patientId={patientLocalId || patientId}><ChronicleTimelinePanel
                        activeEncounter={activeEncounter}
                        activeFilter={activeFilter}
                        encounterCount={encounters?.length || 0}
                        expandedEncounters={expandedEncounters}
                        expandedNoteIds={expandedNoteIds}
                        filteredEntries={filteredEntries}
                        groupedByEncounter={groupedByEncounter}
                        loadMoreRef={loadMoreRef}
                        searchInput={searchInput}
                        selectedEncounter={selectedEncounter}
                        timelineState={chronicleTimelineState}
                        timelineError={timelineError}
                        totalCount={totalCount}
                        userId={user?.id}
                        visitState={visitState}
                        visitScopeOptions={visitScopeOptions}
                        onClearSearch={handleClearTimelineSearch}
                        onCollapseAll={collapseAll}
                        onCopyNote={clinicalPermissions.can_add_note ? handleCopyNote : undefined}
                        onEditNote={clinicalPermissions.can_add_note ? handleEditNote : undefined}
                        onExpandAll={expandAll}
                        onFetchNextPage={fetchNextPage}
                        onFilterChange={setActiveFilter}
                        onNoteUpdated={refetchTimeline}
                        onRecordFluids={fullClinical && nursing ? handleRecordFluids : undefined}
                        onRefresh={refetchTimeline}
                        onSearchInputChange={setSearchInput}
                        onToggleEncounter={toggleEncounter}
                        onToggleNoteExpanded={toggleNoteExpanded}
                        onViewAllHistory={guarded(handleViewAllHistory)}
                        onViewCurrentVisit={guarded(handleViewCurrentVisit)}
                        onViewMedicationHistory={fullClinical && nursing ? handleViewMedicationHistory : undefined}
                        onVisitScopeChange={guarded(handleVisitScopeChange)}
                      /></PrescriptionPatientProvider>
                    </Suspense>
                  )}
                </div>
              </div>
            </div>
          </>
        ) : (
          <ChronicleDeferredBodyPlaceholder />
        )}
      </div>
  );

  return (
    <ChronicleClinicalPermissionsContext.Provider value={clinicalPermissions}>
      <NotePatientContext.Provider value={notePatient}>
        {pageMeta}
        <div className={cn('min-w-0', !isAnySlideOverOpen && 'lg:flex')}>
          {wardList && showChronicleBody && (
            <Suspense fallback={null}>
              <ChronicleWardList
                compact={isAnySlideOverOpen}
                wardId={wardId}
                admissionId={currentAdmissionId}
                wardName={chronicleActiveAdmission.ward_name}
                patientId={patientLocalId || patientId}
                onOpenWardBoard={guarded(handleOpenWardBoard)}
                onBeforeLeave={beforeLeavingChart}
              />
            </Suspense>
          )}
          <div className={cn('min-w-0 max-w-full flex-1 overflow-x-clip bg-transparent', writing && 'md:flex md:items-start')}>
            {chart}
            {showChronicleBody && (
              <Suspense fallback={null}>
                <ChronicleWorkspaceHost
                  activeWorkspace={externallyHostedConsultation && slideOvers.activeSlideOver === 'consultation' ? null : slideOvers.activeSlideOver}
                  workspaceContext={{
                    ...workspaceContext, noteChart, noteGuard,
                    canUsePatientConsent: canUseConsent,
                    onReviewPrescriptions: () => { workspaceContext.onClose?.(); setActiveFilter('medication'); },
                  }}
                />
              </Suspense>
            )}
          </div>
        </div>
      </NotePatientContext.Provider>
    </ChronicleClinicalPermissionsContext.Provider>
  );
}
