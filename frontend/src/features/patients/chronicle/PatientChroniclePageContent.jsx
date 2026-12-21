import { LabComparisonProvider } from '@/components/chronicle/LabComparison';
import { ChronicleClinicalPermissionsContext, chronicleClinicalPermissions } from './clinicalPermissions';
import { CLINICAL_NOTE_TYPES, inferClinicalNoteTypeForRole } from '@/features/clinical-notes/noteTypes';
import { canManageAppointments } from '@/features/appointments/access';
import { NotePatientContext } from '@/features/clinical-notes/NotePatientContext';
import { patientContext as notePatientContext } from '@/features/clinical-notes/model';
import ClipboardList from 'lucide-react/dist/esm/icons/clipboard-list.js';
import { lazy, Suspense, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { optionalReadAccess } from '@/shared/lib/optionalReadAccess';
import { ChronicleVitalsStrip } from './ChronicleVitalsStrip';
import './chronicle.css';
import { ChroniclePanelSwitch } from './ChroniclePanelSwitch';
import PatientIdentityHero from '@/components/chronicle/PatientIdentityHero';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import Info from 'lucide-react/dist/esm/icons/info.js';
import { Button } from '@/components/ui/button';
import { SlideOverColumn } from '@/components/ui/slideOverColumn';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { formatEncounterScopeLabel } from './useChronicleTimelineViewModel';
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
const ChronicleNoteOrderPanel = lazy(() => import('./ChronicleNoteOrderPanel'));
const EMPTY_PROBLEMS = [];

function MobileReferenceBar({ patient, readingPosition, onReturn }) {
  useLayoutEffect(() => {
    const page = document.scrollingElement;
    if (page && readingPosition.current !== null && window.matchMedia('(width < 48rem)').matches) {
      page.scrollTop = readingPosition.current;
    }
  }, [readingPosition]);

  return (
    <div className="sticky top-14 z-20 flex min-w-0 items-center justify-between gap-2 border-b bg-card px-3 py-1 md:hidden">
      <div className="min-w-0">
        <p className="truncate text-sm font-medium">{patient.name}</p>
        <p className="truncate font-mono text-xs text-muted-foreground">{patient.code}</p>
      </div>
      <Button type="button" size="sm" onClick={() => {
        readingPosition.current = document.scrollingElement?.scrollTop ?? null;
        onReturn();
      }}>Return to draft</Button>
    </div>
  );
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

function useSummaryPane(enabled) {
  const pane = useRef(null);
  useLayoutEffect(() => {
    const node = pane.current;
    if (!enabled || !node) return;
    const column = node.parentElement;
    const record = column.closest('.chronicle-record');
    // Until the header scrolls away, the summary starts below the sticky
    // toolbar offset. Measure the column so resizing the pane can't move it.
    let lastTop;
    const measure = () => {
      const top = Math.max(0, Math.ceil(column.getBoundingClientRect().top));
      if (top === lastTop) return;
      lastTop = top;
      node.style.setProperty('--summary-top', `${top}px`);
    };
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(column);
    if (record) observer?.observe(record);
    measure();
    window.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      node.style.removeProperty('--summary-top');
    };
  }, [enabled]);
  return pane;
}

function ChronicleSidebar({
  onHistory,
  onAddMedication,
  onOrderLabs,
  onRecordFluids,
  activeEncounter,
  allergies,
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
  const pane = useSummaryPane(rustV2Mode);
  return (
    <div
      className={cn(
        // Paint the full chart column even when the sticky summary is short.
        'lg:self-stretch lg:[contain:size]',
        rustV2Mode ? 'w-full shrink-0 flex-col border-r border-border bg-sidebar lg:w-[clamp(15rem,21vw,19.5rem)]' : 'hidden lg:flex lg:w-80 lg:flex-col',
        rustV2Mode && !isAnySlideOverOpen && (showSummary ? 'flex lg:@max-[44rem]/record:w-full lg:@max-[44rem]/record:[contain:none]' : 'hidden lg:@min-[44rem]/record:flex'),
        isAnySlideOverOpen && (showSummary ? 'flex w-full lg:flex lg:w-full lg:[contain:none]' : 'hidden lg:hidden'),
      )}
    >
      <div ref={pane} className="chronicle-sticky-pane flex min-h-0 flex-col lg:sticky lg:z-10 lg:overflow-hidden">
        <Suspense fallback={<Skeleton className="h-80 w-full rounded-lg" />}>
          {!rustV2Mode && (
            <div className="w-80 border-r border-border bg-muted/20 p-6">
              <ProblemListSidebar patientId={patientId} />
            </div>
          )}
          <ClinicalSummarySidebar
            onProblemHistory={() => onHistory('problem')}
            onMedicationHistory={() => onHistory('medication')}
            onLabHistory={() => onHistory('lab_result')}
            onAddMedication={onAddMedication}
            onOrderLabs={onOrderLabs}
            onRecordFluids={onRecordFluids}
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
          />
        </Suspense>
      </div>
    </div>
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
  fetchNextPage,
  filteredEntries,
  groupedByEncounter,
  handleClearTimelineSearch,
  handleOpenWardBoard,
  onNoteAccessDenied,
  handleVisitScopeChange,
  handleViewAllHistory,
  handleViewCurrentVisit,
  isAnySlideOverOpen,
  labResults,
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
    workspaceContext,
  } = workspaceActions;
  const {
    canOpenWardBoard,
    canUseAiAssistant,
    canViewNursingClinical,
    nursing,
    canUseStandaloneClinicalWorkflows,
    rustV2Mode,
  } = modeState;
  const {
    canViewDischargeCase,
    dischargeCaseAdmissionId,
  } = dischargeState;
  const {
    expandedNoteIds,
    toggleNoteExpanded,
  } = timelineExpansion;
  const clinicalPermissions = useMemo(() => chronicleClinicalPermissions(chronicleContext, rustV2Mode), [chronicleContext, rustV2Mode]);
  const fullClinical = clinicalPermissions.can_view_full_clinical;
  const canUseConsent = canUsePatientConsent(user);
  const currentAdmissionId = chronicleActiveAdmission?.admission_id || chronicleActiveAdmission?.id || chronicleActiveAdmission?.admission_case_id;
  const { writableEncounter, writableAdmissionId, writableWardId } = workspaceContext;
  const noteEncounter = rustV2Mode ? writableEncounter : selectedEncounter || activeEncounter;
  const notePatient = useMemo(() => ({
    ...notePatientContext(patientForChronicle),
    id: patientLocalId || patientId,
    encounterId: noteEncounter?.id ?? null,
    encounterStatus: noteEncounter?.v2_status || noteEncounter?.status || null,
    admissionId: writableAdmissionId ?? null,
    wardId: writableWardId ?? null,
    onNoteAccessDenied,
  }), [patientForChronicle, patientLocalId, patientId, noteEncounter, writableAdmissionId, writableWardId, onNoteAccessDenied]);
  const access = user?.accessContext;
  const canViewInsurance = !rustV2Mode || (userHasCapability(user, 'billing.view') && access?.features?.includes('billing')
    && access?.patient_visibility?.includes('billing') && access?.patient_visibility?.includes('demographics')
    && userHasCapability(user, 'patient.demographics.view'));
  // Role only affects order and new draft defaults. A clinician may hold both sets of grants.
  const role = user?.role || user?.user_type;
  const roleNoteType = inferClinicalNoteTypeForRole(role);
  const nursingFirst = rustV2Mode && fullClinical && (clinicalPermissions.can_record_vitals || canViewNursingClinical)
    && (roleNoteType === CLINICAL_NOTE_TYPES.NURSING || ((!role || role === 'staff') && !clinicalPermissions.can_prescribe));
  const [showSummary, setShowSummary] = useState(false);
  const slideOverColumn = useRef(null);
  const noteGuard = useRef(null);
  const beforeLeavingChart = () => !splitPanel && !ordering && (noteGuard.current?.() ?? true);
  const guarded = action => action && ((...args) => {
    if (beforeLeavingChart()) action(...args);
  });
  const ordinaryNote = rustV2Mode && !workspaceContext.noteDraft?.medicalSummaryCase;
  const writing = ordinaryNote && slideOvers.activeSlideOver === 'note' && clinicalPermissions.can_add_note;
  const [showReference, setShowReference] = useState(false);
  const readingPosition = useRef(null);
  const ordering = writing && Boolean(workspaceContext.noteOrder);
  const showDraft = () => setShowReference(false);
  const startWriting = () => {
    showDraft();
    handleAddNote();
  };
  const openOrder = () => {
    showDraft();
    handleOrderLabs();
  };
  const overlay = isAnySlideOverOpen && !writing;
  const splitPanel = rustV2Mode && overlay;
  const besideChart = writing || splitPanel;
  // Reference actions remain available. Launching a second editor from the
  // chart would replace a live workspace without running its close guard.
  const launch = action => splitPanel ? undefined : action;
  const wardId = chronicleActiveAdmission?.ward_id;
  const wardList = rustV2Mode && canOpenWardBoard && fullClinical && wardId
    && optionalReadAccess(user).wardWork;
  const noteChart = ordinaryNote && clinicalPermissions.can_add_note ? {
    recentVitals, labResults, medications, problemSummaries,
    defaultNoteType: nursingFirst ? CLINICAL_NOTE_TYPES.NURSING : roleNoteType,
    onOrderLabs: clinicalPermissions.can_order_labs ? openOrder : undefined,
    onViewChart: () => { setShowSummary(false); setShowReference(true); },
    onShowDraft: showDraft,
    visitLabel: writableEncounter
      ? formatEncounterScopeLabel(writableEncounter, writableEncounter.id)
      : 'Patient record · no linked visit',
  } : null;

  const chart = (
      <div className={cn('min-w-0 flex-1 overflow-x-clip', rustV2Mode && 'chronicle-record lg:flex lg:flex-col', ordering && 'hidden lg:hidden', writing && !showReference && 'max-md:hidden')}>
        {writing && showReference && (
          <MobileReferenceBar patient={notePatient} readingPosition={readingPosition} onReturn={showDraft} />
        )}
        <div data-perf-ready="patient-chronicle">
          <PatientIdentityHero
            referenceOnly={splitPanel}
            accessControls={<>
              {rustV2Mode && !fullClinical && (
                <Popover>
                  <PopoverTrigger asChild>
                    <button type="button" className="inline-flex min-h-6 items-center gap-1 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground pointer-coarse:min-h-10">
                      Summary access <Info className="size-3.5" aria-hidden="true" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent aria-label="Summary access" className="text-sm">
                    You can view medication, vital sign and lab summaries. Full clinical access is required for notes, detailed records and clinical changes.
                  </PopoverContent>
                </Popover>
              )}
              {emergencyAccess && <ChronicleEmergencyAccess {...emergencyAccess} />}
            </>}
            compact={rustV2Mode}
            nursingFirst={nursingFirst}
            onOpenBoard={rustV2Mode && canOpenWardBoard && optionalReadAccess(user).wardWork ? guarded(handleOpenWardBoard) : undefined}
            onOpenCharts={rustV2Mode && fullClinical && userHasCapability(user, 'clinical_documentation.view') ? handleViewConfiguredCharts : undefined}
            patient={patientForChronicle}
            allergies={allergies}
            onActionIntent={rustV2Mode ? undefined : prefetchActionResources}
            onAskChronicle={canUseAiAssistant ? handleAskChronicle : undefined}
            onPreviewNoteTemplate={rustV2Mode && fullClinical && userHasCapability(user, 'clinical_documentation.view') && user?.accessContext?.features?.includes('encounters') && user?.accessContext?.features?.includes('patients') ? handlePreviewNoteTemplate : undefined}
            onAddNote={clinicalPermissions.can_add_note ? startWriting : undefined}
            onRecordVitals={clinicalPermissions.can_record_vitals ? handleRecordVitals : undefined}
            onPrescribe={clinicalPermissions.can_prescribe ? handlePrescribe : undefined}
            onOrderLabs={clinicalPermissions.can_order_labs ? openOrder : undefined}
            onRequestConsult={!rustV2Mode ? handleRequestConsult : undefined}
            onPatientConsent={canUseConsent ? handlePatientConsent : undefined}
            onShareRecord={!rustV2Mode && fullClinical ? handleShareRecord : undefined}
            onReceiveRecord={!rustV2Mode && fullClinical ? handleReceiveRecord : undefined}
            onScheduleFollowUp={!rustV2Mode || canManageAppointments(user) ? handleScheduleFollowUp : undefined}
            onViewTreatmentSheet={canViewNursingClinical && (rustV2Mode ? writableAdmissionId : currentAdmissionId) ? handleViewTreatmentSheet : undefined}
            onViewMedicationCourses={rustV2Mode && canUseTreatmentCourses(user, fullClinical) ? handleViewMedicationCourses : undefined}
            onViewAdmissionFollowUp={rustV2Mode && canUseAdmissionAdvisories(user, fullClinical) ? handleViewAdmissionFollowUp : undefined}
            onMoveAdmission={rustV2Mode && canUseAdmissionMoves(user, fullClinical) ? handleMoveAdmission : undefined}
            onViewPatientHandover={rustV2Mode && canViewNursingClinical ? handleViewPatientHandover : undefined}
            onViewMedicationHistory={canViewNursingClinical ? handleViewMedicationHistory : undefined}
            onRecordFluids={canViewNursingClinical ? handleRecordFluids : undefined}
            onStartDischarge={canUseStandaloneClinicalWorkflows ? handleStartDischarge : undefined}
            onManageInsurance={canViewInsurance ? handleManageInsurance : undefined}
            onPrintSummary={fullClinical ? handlePrintSummary : undefined}
            insurance={patientInsurance}
            activeAdmission={chronicleActiveAdmission}
          />
        </div>

        {rustV2Mode && <ChronicleVitalsStrip
          vitals={recentVitals}
          entries={chronicleContext?.summaries?.vitals}
          encounterId={activeEncounter?.id}
          onRecord={launch(clinicalPermissions.can_record_vitals && writableAdmissionId ? handleRecordVitals : undefined)}
          onViewTrends={launch(nursing ? () => handleViewTrends('vitals') : undefined)}
        />}

        <WardBoardQuickAction
          canOpenWardBoard={!rustV2Mode && canOpenWardBoard}
          onOpenWardBoard={handleOpenWardBoard}
        />

        {rustV2Mode && canViewNursingClinical && <Suspense fallback={null}>
          <NursingRelease admission={chronicleContext?.active_admission} patientId={patientLocalId || patientId} />
        </Suspense>}

        <ChronicleDischargeClearance
          admissionId={dischargeCaseAdmissionId}
          canViewDischargeCase={canViewDischargeCase}
        />

        {rustV2Mode && (
          <div className={cn("flex items-center gap-1 border-b p-1", !splitPanel && 'lg:@min-[44rem]/record:hidden')} role="group" aria-label="Patient record view">
            <Button type="button" size="sm" variant={showSummary ? 'ghost' : 'secondary'} aria-pressed={!showSummary} onClick={() => setShowSummary(false)}>Chronicle</Button>
            <Button type="button" size="sm" variant={showSummary ? 'secondary' : 'ghost'} aria-pressed={showSummary} onClick={() => setShowSummary(true)}>Summary</Button>
          </div>
        )}
        <div className={cn('flex min-w-0 max-w-full overflow-x-clip lg:grow', !rustV2Mode && overlay && 'lg:mr-[50%]')}>
          <ChronicleSidebar
            onHistory={filter => {
              handleClearTimelineSearch();
              handleViewAllHistory();
              setActiveFilter(filter);
              setShowSummary(false);
            }}
            onAddMedication={launch(clinicalPermissions.can_prescribe ? handlePrescribe : undefined)}
            onOrderLabs={launch(clinicalPermissions.can_order_labs ? openOrder : undefined)}
            onRecordFluids={launch(canViewNursingClinical ? handleRecordFluids : undefined)}
            activeEncounter={activeEncounter}
            allergies={allergies}
            canViewNursingClinical={canViewNursingClinical}
            isAnySlideOverOpen={overlay}
            showSummary={showSummary}
            labResults={labResults}
            medications={medications}
            patient={patientForChronicle}
            patientId={patientId}
            problems={problemSummaries}
            recentVitals={recentVitals}
            rustV2Mode={rustV2Mode}
            onViewVitalsTrends={launch(nursing ? () => handleViewTrends('vitals') : undefined)}
            onViewFluidTrends={launch(canViewNursingClinical ? () => handleViewTrends('fluids') : undefined)}
          />
          <div className={cn('min-w-0 flex-1',
            showSummary && (splitPanel ? 'hidden' : 'hidden lg:@min-[44rem]/record:block'))}>
            <div className="p-3 max-sm:pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:p-4">
              <Suspense fallback={(
                <div className="space-y-3">
                  <Skeleton className="h-16 w-full rounded-lg" />
                  <Skeleton className="h-32 w-full rounded-lg" />
                  <Skeleton className="h-32 w-full rounded-lg" />
                </div>
              )}>
                <PrescriptionPatientProvider patient={patientForChronicle} patientId={patientLocalId || patientId}>
                  <LabComparisonProvider patientId={rustV2Mode ? (patientLocalId || patientId) : null} labs={labResults} entries={filteredEntries}>
                  <ChronicleTimelinePanel
                    activeEncounter={activeEncounter}
                    activeFilter={activeFilter}
                    patientId={patientLocalId || patientId}
                    rustV2Mode={rustV2Mode}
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
                    onCopyNote={launch(clinicalPermissions.can_add_note ? handleCopyNote : undefined)}
                    onEditNote={launch(clinicalPermissions.can_add_note ? handleEditNote : undefined)}
                    onFetchNextPage={fetchNextPage}
                    onFilterChange={setActiveFilter}
                    onNoteUpdated={refetchTimeline}
                    onRefresh={refetchTimeline}
                    onSearchInputChange={setSearchInput}
                    onToggleNoteExpanded={toggleNoteExpanded}
                    onViewAllHistory={handleViewAllHistory}
                    onViewCurrentVisit={handleViewCurrentVisit}
                    onVisitScopeChange={handleVisitScopeChange}
                  />
                  </LabComparisonProvider>
                </PrescriptionPatientProvider>
              </Suspense>
            </div>
          </div>
        </div>
      </div>
  );

  return (
    <ChronicleClinicalPermissionsContext.Provider value={clinicalPermissions}>
      <NotePatientContext.Provider value={notePatient}>
        {pageMeta}
        <div className={cn('chronicle-layout min-w-0 flex-1', splitPanel && 'chronicle-panel-mode', !isAnySlideOverOpen && 'lg:flex', besideChart && 'md:flex md:flex-col')}>
          {splitPanel && <ChroniclePanelSwitch key={slideOvers.activeSlideOver} patient={notePatient} />}
          {wardList && (
            <Suspense fallback={null}>
              <ChronicleWardList
                compact={isAnySlideOverOpen}
                navigationPaused={splitPanel || ordering}
                wardId={wardId}
                admissionId={currentAdmissionId}
                wardName={chronicleActiveAdmission.ward_name}
                patientId={patientLocalId || patientId}
                onOpenWardBoard={guarded(handleOpenWardBoard)}
                onBeforeLeave={beforeLeavingChart}
              />
            </Suspense>
          )}
          <div className={cn('min-w-0 max-w-full flex-1 overflow-x-clip bg-transparent', besideChart ? 'chronicle-split md:flex' : 'lg:flex lg:flex-col')}>
            {ordering && (
              <Suspense fallback={<Skeleton className="h-48 flex-1" />}>
                <ChronicleNoteOrderPanel workspaceContext={workspaceContext} />
              </Suspense>
            )}
            {chart}
            <div ref={slideOverColumn} className={cn(
              splitPanel ? 'chronicle-panel-pane chronicle-sticky-pane' : 'contents',
              writing && (showReference || ordering) && 'hidden md:contents',
            )}>
              <SlideOverColumn.Provider value={besideChart ? slideOverColumn : null}>
                <Suspense fallback={null}>
                  <ChronicleWorkspaceHost
                    activeWorkspace={externallyHostedConsultation && slideOvers.activeSlideOver === 'consultation' ? null : slideOvers.activeSlideOver}
                    workspaceContext={{
                      ...workspaceContext, noteChart, noteGuard, canViewNursingClinical,
                      onMonitorFluids: canViewNursingClinical ? workspaceContext.onMonitorFluids : undefined,
                      onReviewSelectedAdmissionMar: canViewNursingClinical ? workspaceContext.onReviewSelectedAdmissionMar : undefined,
                      canUsePatientConsent: canUseConsent,
                      onReviewPrescriptions: () => { workspaceContext.onClose?.(); setActiveFilter('medication'); },
                    }}
                  />
                </Suspense>
              </SlideOverColumn.Provider>
            </div>
          </div>
        </div>
      </NotePatientContext.Provider>
    </ChronicleClinicalPermissionsContext.Provider>
  );
}
