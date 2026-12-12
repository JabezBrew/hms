import { useLayoutEffect, useRef, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { useIsMobile } from '@/hooks/use-mobile';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useNoteAccess } from '../hooks/useNoteAccess';
import { useNoteCommand } from '../hooks/useNoteCommand';
import { patientContext } from '../model';
import { NoteForm, NoteFormActions } from './NoteForm';
import { useNoteDraft } from '../hooks/useNoteDraft';
import { NoteCommandResult, NoteCommandActions } from './NoteCommandResult';
import { NoteUnavailable } from './NoteUnavailable';
import { MedicalSummarySubmission } from './MedicalSummarySubmission';
import { MedicalSummaryDraftPicker } from './MedicalSummaryDraftPicker';
import { NoteEvidence } from './NoteEvidence';
import { inferClinicalNoteTypeForRole } from '../noteTypes';

function NoteFrame({ inline, ...props }) {
  return inline ? <ChartComposer {...props} /> : <ModalFrame {...props} />;
}

function ChartComposer({ close, busy, children }) {
  const mobile = useIsMobile();
  if (!mobile) {
    return (
      <Dialog open modal={false} onOpenChange={next => { if (!next) close(); }}>
        <DialogPrimitive.Content
          className="print:hidden sticky top-16 flex max-h-[calc(100dvh-7rem)] min-w-0 w-[clamp(21rem,35vw,35rem)] shrink-0 flex-col gap-3 self-start border-l bg-card p-4 [overflow-wrap:anywhere] [&_button]:h-auto [&_button]:min-h-8 [&_button]:whitespace-normal [&_textarea]:min-h-32"
          onInteractOutside={event => event.preventDefault()}
          onOpenAutoFocus={event => {
            const title = event.currentTarget.querySelector('#clinical-note-title');
            if (title) { event.preventDefault(); title.focus({ preventScroll: true }); }
          }}
        >
          {children}
        </DialogPrimitive.Content>
      </Dialog>
    );
  }
  return <ModalFrame compact close={close} busy={busy}>{children}</ModalFrame>;
}

function ModalFrame({ close, busy, children, compact }) {
  return (
    <Dialog open onOpenChange={next => { if (!next) close(); }}>
      <DialogContent
        className={compact
          ? 'flex max-h-[96dvh] min-w-0 flex-col gap-2 overflow-hidden p-4 sm:max-w-3xl'
          : 'flex max-h-[92dvh] min-w-0 flex-col overflow-hidden sm:max-w-3xl'}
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

function Workspace({ open, noteChart, noteGuard, renderMobileContextDock, onClose, patient, encounterId, scope, canWrite, onNoteCreated, noteDraftOverrides, user, canPreviewTemplates, onPreviewDenied, previewOnly = false }) {
  const headerRef = useRef(null);
  const draft = useNoteDraft({
    title: noteDraftOverrides?.title || '',
    note_type: noteDraftOverrides?.noteType || inferClinicalNoteTypeForRole(user?.role || user?.user_type),
    body: '',
  });
  const controller = useNoteCommand(scope, patient.id);
  const medicalSummaryCase = noteDraftOverrides?.medicalSummaryCase;
  const [submissionBusy, setSubmissionBusy] = useState(false);
  const [pickingSavedSummary, setPickingSavedSummary] = useState(false);
  const [reviewedSummary, setReviewedSummary] = useState(null);
  const busy = controller.busy || submissionBusy;
  const close = () => { if (!busy) onClose(); };
  const recording = !pickingSavedSummary && !reviewedSummary;
  const savedNote = controller.saved?.note || reviewedSummary;
  const dirty = !savedNote && Boolean(draft.form.title || draft.form.body || draft.revision);
  useDraftGuard(medicalSummaryCase ? null : noteGuard, busy, dirty);
  if (!open) return null;

  // Only composition shares the screen. Review, dispatch and receipt recovery
  // keep their modal focus and interaction lock.
  const inline = noteChart && !draft.review && !busy && !controller.unknown && !savedNote;
  return <NoteFrame inline={inline} close={close} busy={busy}>
      <DialogHeader ref={headerRef} tabIndex={-1} className={noteChart ? 'gap-1 text-left [overflow-wrap:anywhere]' : undefined}>
        <DialogTitle>{previewOnly ? 'Preview note template' : medicalSummaryCase ? 'Medical discharge summary' : 'New clinical note'}</DialogTitle>
        <DialogDescription>{patient.name} · {patient.code}{previewOnly ? ' · Local unsaved preview. This panel saves nothing.' : ''}</DialogDescription>
        {noteChart?.visitLabel && <p className="text-xs font-medium text-muted-foreground">{noteChart.visitLabel}</p>}
        {renderMobileContextDock?.(headerRef)}
      </DialogHeader>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto pr-1">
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
          : <NoteForm {...{ noteChart, patient, encounterId, scope, controller, canWrite, draft, previewOnly, canPreviewTemplates, onPreviewDenied }} medicalSummary={Boolean(medicalSummaryCase)} />)}
        {medicalSummaryCase && <MedicalSummarySubmission
          caseId={medicalSummaryCase}
          encounterId={encounterId}
          actorId={user?.id}
          note={savedNote}
          canWrite={canWrite}
          onBusy={setSubmissionBusy}
        />}
      </div>
      <DialogFooter className="shrink-0 flex-wrap gap-2 border-t pt-4">
        {controller.unknown ? <NoteCommandActions {...{ controller, canWrite }} />
          : recording && !previewOnly && !savedNote && <NoteFormActions
            {...{ patient, encounterId, controller, draft }}
            canWrite={canWrite && !busy}
            medicalSummary={Boolean(medicalSummaryCase)}
          />}
        {savedNote && <Button type="button" disabled={busy} onClick={() => { try { onNoteCreated?.(); } finally { close(); } }}>Return to Chronicle</Button>}
        <Button type="button" variant="outline" disabled={busy} onClick={close}>Close</Button>
      </DialogFooter>
  </NoteFrame>;
}
function AccessCheckedWorkspace(props) {
  const [denied, setDenied] = useState(false);
  if (denied) return <NoteUnavailable open={props.open} onClose={props.onClose} onRetry={() => setDenied(false)} retryLabel="Start a new empty preview" title="Template preview access unavailable">Current patient or template access could not be confirmed. Protected previews and local copies have been cleared. Start empty to choose a revision again. The next generated preview checks current patient access.</NoteUnavailable>;
  return <Workspace {...props} onPreviewDenied={() => setDenied(true)} />;
}
export default function ClinicalNoteWorkspace(props) {
  const access = useNoteAccess(); const patient = patientContext(props.patient); const encounterId = props.encounter?.id || null;
  if ((props.previewOnly && !access.canPreviewTemplates) || !access.canRead || (!props.previewOnly && !access.canWrite) || !patient.id) return <NoteUnavailable open={props.open} onClose={props.onClose}>{props.previewOnly ? 'Current Full clinical read access, patient and encounter features, and documentation view permission are required for patient-aware preview.' : access.readonlyMessage || 'Current full clinical access and note-writing permission are required.'}</NoteUnavailable>;
  if (props.noteDraftOverrides?.medicalSummaryCase && encounterId !== props.noteDraftOverrides.encounterId) return <NoteUnavailable open={props.open} onClose={props.onClose} title="Discharge encounter unavailable">Open the current discharge case to select this patient’s admission encounter.</NoteUnavailable>;
  const encounterStatus = props.encounter?.v2_status || props.encounter?.status;
  if (!props.previewOnly && encounterId && !['in_progress', 'in-progress'].includes(encounterStatus)) return <NoteUnavailable open={props.open} onClose={props.onClose} title="Selected encounter unavailable for new notes">Choose an active encounter in Chronicle before linking a new note. Earlier notes remain readable and can be amended when authorized.</NoteUnavailable>;
  return <AccessCheckedWorkspace key={JSON.stringify([access.scope, patient.id, encounterId, encounterStatus, props.admissionId || null, props.noteDraftOverrides?.medicalSummaryCase || null, Boolean(props.previewOnly)])} {...props} {...access} patient={patient} encounterId={encounterId} />;
}
