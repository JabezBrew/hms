import { useContext, useLayoutEffect, useRef, useState } from 'react';
import X from 'lucide-react/dist/esm/icons/x.js';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { SlideOverSurface } from '@/components/ui/SlideOverSurface';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, SplitSurface } from '@/components/ui/dialog';
import { useNoteAccess } from '../hooks/useNoteAccess';
import { useNoteCommand } from '../hooks/useNoteCommand';
import { patientContext } from '../model';
import { NoteForm, NoteFormActions } from './NoteForm';
import { useNoteDraft, useRetainNoteDraft } from '../hooks/useNoteDraft';
import { clearPatientNoteDrafts, NoteDraftSession, useNoteDraftRevocation } from '../noteDraftSession';
import { useDraftSlots } from '../hooks/useDraftSlots';
import { NoteDraftControls } from './NoteDraftControls';
import { NoteCommandResult, NoteCommandActions } from './NoteCommandResult';
import { NoteUnavailable } from './NoteUnavailable';
import { MedicalSummarySubmission } from './MedicalSummarySubmission';
import { MedicalSummaryDraftPicker } from './MedicalSummaryDraftPicker';
import { NoteEvidence } from './NoteEvidence';
import { inferClinicalNoteTypeForRole } from '../noteTypes';

function NoteFrame({ inline, ...props }) {
  return inline ? <ChartComposer {...props} /> : <WorkspaceFrame {...props} />;
}

function ChartComposer({ close, busy, children }) {
  const panelRef = useRef(null);
  return (
    <Dialog open modal={false} onOpenChange={next => { if (!next) close(); }}>
      <DialogPrimitive.Content
        asChild
        ref={panelRef}
        data-chronicle-draft=""
        onEscapeKeyDown={event => {
          if (busy || event.isComposing || event.repeat || !panelRef.current?.contains(event.target)) event.preventDefault();
        }}
        className="chronicle-sticky-pane print:hidden fixed inset-x-0 top-14 z-[100] flex h-[calc(100dvh-3.5rem)] min-w-0 shrink-0 flex-col gap-2 self-stretch overflow-hidden border-l bg-card p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:sticky md:inset-auto md:z-auto md:h-auto md:w-[clamp(21rem,35vw,35rem)] md:gap-3 md:p-4 [overflow-wrap:anywhere] [&_button]:h-auto [&_button]:min-h-8 [&_button]:whitespace-normal [&_textarea]:min-h-36"
        onInteractOutside={event => event.preventDefault()}
        onOpenAutoFocus={event => {
          const title = event.currentTarget.querySelector('#clinical-note-title');
          if (title) { event.preventDefault(); title.focus({ preventScroll: true }); }
        }}
      >
        <SlideOverSurface as={SplitSurface} placement="inline" widthKey="note">{children}</SlideOverSurface>
      </DialogPrimitive.Content>
    </Dialog>
  );
}

function WorkspaceFrame({ close, busy, children, split, widthKey }) {
  return (
    <Dialog split={split} open onOpenChange={next => { if (!next) close(); }}>
      <DialogContent
        widthKey={widthKey}
        className={split ? 'min-w-0 gap-3 overflow-hidden p-4' : 'flex max-h-[94dvh] min-w-0 flex-col gap-3 overflow-hidden p-4 sm:max-w-[min(48rem,calc(100%-2rem))] sm:p-6'}
        onEscapeKeyDown={event => { if (busy) event.preventDefault(); }}
        onInteractOutside={event => { if (busy) event.preventDefault(); }}
      >
        {children}
      </DialogContent>
    </Dialog>
  );
}

function useDraftGuard(guard, busy, dirty) {
  useLayoutEffect(() => {
    if (!guard || (!busy && !dirty)) return;
    // Ward and visit buttons also guard programmatic navigation. A Link click
    // and its same-document navigation must share one confirmation.
    let approved = false;
    const leave = () => {
      if (busy || approved) return approved;
      approved = window.confirm('Leave this chart and discard the unsaved note?');
      if (approved) setTimeout(() => { approved = false; }, 0);
      return approved;
    };
    guard.current = leave;
    const linkClick = event => {
      const link = event.target.closest?.('a[href]');
      if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey
        || event.shiftKey || event.altKey || link.target || link.hasAttribute('download')) return;
      if (link.origin !== location.origin || (link.pathname === location.pathname && link.search === location.search)) return;
      if (!leave()) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const navigating = event => {
      if (!event.cancelable || !event.destination.sameDocument || event.hashChange) return;
      const target = new URL(event.destination.url);
      if (target.pathname === location.pathname && target.search === location.search) return;
      if (!leave()) event.preventDefault();
    };
    const beforeUnload = event => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', beforeUnload);
    document.addEventListener('click', linkClick, true);
    window.navigation?.addEventListener('navigate', navigating);
    return () => {
      guard.current = null;
      window.removeEventListener('beforeunload', beforeUnload);
      document.removeEventListener('click', linkClick, true);
      window.navigation?.removeEventListener('navigate', navigating);
    };
  }, [guard, busy, dirty]);
}

function Workspace({ slot, open, split = false, noteChart, noteGuard, renderMobileContextDock, onClose, patient, encounterId, scope, canWrite, onNoteCreated, noteDraftOverrides, user, canPreviewTemplates, onPreviewDenied, previewOnly = false }) {
  const headerRef = useRef(null);
  const draft = useNoteDraft({
    title: noteDraftOverrides?.title || '',
    note_type: noteDraftOverrides?.noteType || noteChart?.defaultNoteType || inferClinicalNoteTypeForRole(user?.role || user?.user_type),
    body: '',
  }, slot?.retained);
  const controller = useNoteCommand(scope, patient.id, undefined, slot?.retained?.recovery);
  const medicalSummaryCase = noteDraftOverrides?.medicalSummaryCase;
  const [submissionBusy, setSubmissionBusy] = useState(false);
  const [pickingSavedSummary, setPickingSavedSummary] = useState(false);
  const [reviewedSummary, setReviewedSummary] = useState(null);
  const busy = controller.busy || submissionBusy;
  const locked = busy || noteChart?.orderOpen === true;
  const dirty = useRetainNoteDraft(slot, draft, controller,
    open && Boolean(locked || draft.review || controller.unknown || controller.saved));
  const close = () => {
    if (locked) return;
    if (controller.saved) slot?.remove();
    onClose();
  };
  const recording = !pickingSavedSummary && !reviewedSummary;
  const savedNote = controller.saved?.note || reviewedSummary;
  useDraftGuard(medicalSummaryCase ? null : noteGuard, locked, !slot && dirty);
  if (!open) return null;

  // Only composition shares the screen. Review, dispatch and receipt recovery
  // keep their modal focus and interaction lock.
  const composing = !draft.review && !busy && !controller.unknown && !savedNote;
  const inline = noteChart && composing;
  return <NoteFrame inline={inline} widthKey={previewOnly ? 'noteTemplatePreview' : medicalSummaryCase ? 'dischargeSummary' : 'note'} split={(previewOnly || split) && composing} close={close} busy={locked}>
      <DialogHeader ref={headerRef} tabIndex={-1} className={noteChart ? 'gap-1 text-left [overflow-wrap:anywhere]' : undefined}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1">
            <DialogTitle>{previewOnly ? 'Preview note template' : medicalSummaryCase ? 'Medical discharge summary' : draft.source ? 'Amend clinical note' : 'New clinical note'}</DialogTitle>
            <DialogDescription>{patient.name} · {patient.code}{previewOnly ? ' · Local unsaved preview. This panel saves nothing.' : ''}</DialogDescription>
          </div>
          {inline && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              disabled={locked}
              onClick={close}
              aria-label="Close note workspace"
              className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
            >
              <X className="size-4" aria-hidden="true" />
            </Button>
          )}
        </div>
        {noteChart?.visitLabel && <p className="text-xs font-medium text-muted-foreground">{draft.source ? 'Amendment to the original record' : noteChart.visitLabel}</p>}
        {slot?.retained?.copiedFrom && <p className="text-xs text-muted-foreground">
          Copied from {slot.retained.copiedFrom.author || 'unknown author'} · {new Date(slot.retained.copiedFrom.created).toLocaleString()}
        </p>}
        <div className="flex flex-wrap items-center gap-1">
          {inline && noteChart.onViewChart && <Button type="button" size="sm" variant="outline" className="md:hidden" disabled={locked} onClick={noteChart.onViewChart}>View chart</Button>}
          {inline && noteChart.onOrderLabs && <Button type="button" size="sm" variant="outline" disabled={locked} onClick={noteChart.onOrderLabs}>Order labs</Button>}
          {renderMobileContextDock?.(headerRef)}
        </div>
        {slot && <NoteDraftControls slot={slot} locked={locked} saved={Boolean(savedNote)} unknown={controller.unknown} canDiscard={dirty && !controller.unknown} />}
      </DialogHeader>
      <div className="-m-1.5 flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-1.5">
        {medicalSummaryCase && recording && !savedNote && !controller.unknown && <Button
          type="button"
          variant="outline"
          className="self-start"
          disabled={busy}
          onClick={() => setPickingSavedSummary(true)}
        >Choose a saved summary</Button>}
        {pickingSavedSummary && <MedicalSummaryDraftPicker
          patientId={patient.id}
          encounterId={encounterId}
          actorId={user?.id}
          onReview={(note) => { setReviewedSummary(note); setPickingSavedSummary(false); }}
          onClose={() => setPickingSavedSummary(false)}
        />}
        {reviewedSummary && <NoteEvidence note={reviewedSummary} title="Reviewed medical discharge summary" />}
        {recording && (controller.saved || controller.unknown
          ? <NoteCommandResult {...{ controller, canWrite }} />
          : <NoteForm {...{ noteChart, patient, encounterId, scope, controller, canWrite, draft, previewOnly, canPreviewTemplates, onPreviewDenied }} medicalSummary={Boolean(medicalSummaryCase)} sessionDraft={Boolean(slot)} />)}
        {medicalSummaryCase && <MedicalSummarySubmission
          caseId={medicalSummaryCase}
          encounterId={encounterId}
          actorId={user?.id}
          note={savedNote}
          canWrite={canWrite}
          onBusy={setSubmissionBusy}
        />}
      </div>
      <DialogFooter className="shrink-0 flex-row flex-wrap justify-end gap-2 border-t pt-3 [&_button]:h-auto [&_button]:whitespace-normal [&_button]:py-2 max-sm:[&_button]:px-2">
        {controller.unknown ? <NoteCommandActions {...{ controller, canWrite }} />
          : recording && !previewOnly && !savedNote && <NoteFormActions
            {...{ patient, encounterId, controller, draft }}
            canWrite={canWrite && !locked}
            medicalSummary={Boolean(medicalSummaryCase)}
          />}
        {savedNote && <Button type="button" disabled={busy} onClick={() => { try { onNoteCreated?.(); } finally { close(); } }}>Return to Chronicle</Button>}
        <Button type="button" variant="outline" disabled={locked} onClick={close}>Close</Button>
      </DialogFooter>
  </NoteFrame>;
}
function SessionWorkspace(props) {
  const slot = useDraftSlots(props);
  return <Workspace key={slot.id} {...props} slot={slot} />;
}

function AccessCheckedWorkspace(props) {
  const session = useContext(NoteDraftSession);
  const [denied, setDenied] = useState(false);
  useNoteDraftRevocation(patientId => { if (patientId === props.patient.id) setDenied(true); });
  if (denied && !props.previewOnly) return (
    <NoteUnavailable open={props.open} onClose={props.onClose} title="Note access unavailable">
      Current access could not be confirmed. Local drafts for this patient have been cleared. Reopen the chart to check access.
    </NoteUnavailable>
  );
  if (denied) return <NoteUnavailable open={props.open} onClose={props.onClose} onRetry={() => setDenied(false)} retryLabel="Start a new empty preview" title="Template preview access unavailable">Current patient or template access could not be confirmed. Protected previews and local copies have been cleared. Start empty to choose a revision again. The next generated preview checks current patient access.</NoteUnavailable>;
  const Editor = session && !props.previewOnly && !props.noteDraftOverrides?.medicalSummaryCase ? SessionWorkspace : Workspace;
  return <Editor {...props} onPreviewDenied={() => clearPatientNoteDrafts(props.patient.id)} />;
}
export default function ClinicalNoteWorkspace(props) {
  const access = useNoteAccess(); const patient = patientContext(props.patient); const encounterId = props.encounter?.id || null;
  if ((props.previewOnly && !access.canPreviewTemplates) || !access.canRead || (!props.previewOnly && !access.canWrite) || !patient.id) return <NoteUnavailable open={props.open} onClose={props.onClose}>{props.previewOnly ? 'Current Full clinical read access, patient and encounter features, and documentation view permission are required for patient-aware preview.' : access.readonlyMessage || 'Current full clinical access and note-writing permission are required.'}</NoteUnavailable>;
  if (props.noteDraftOverrides?.medicalSummaryCase && encounterId !== props.noteDraftOverrides.encounterId) return <NoteUnavailable open={props.open} onClose={props.onClose} title="Discharge encounter unavailable">Open the current discharge case to select this patient’s admission encounter.</NoteUnavailable>;
  const encounterStatus = props.encounter?.v2_status || props.encounter?.status;
  if (!props.previewOnly && encounterId && !['in_progress', 'in-progress'].includes(encounterStatus)) return <NoteUnavailable open={props.open} onClose={props.onClose} title="Selected encounter unavailable for new notes">Choose an active encounter in Chronicle before linking a new note. Earlier notes remain readable and can be amended when authorized.</NoteUnavailable>;
  return <AccessCheckedWorkspace key={JSON.stringify([access.scope, patient.id, encounterId, encounterStatus, props.admissionId || null, props.wardId || null, props.noteDraftOverrides?.medicalSummaryCase || null, Boolean(props.previewOnly)])} {...props} {...access} patient={patient} encounterId={encounterId} />;
}
