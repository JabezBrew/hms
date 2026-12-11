import { useState } from 'react';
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

function Workspace({ open, onClose, patient, encounterId, scope, canWrite, onNoteCreated, noteDraftOverrides, user, canPreviewTemplates, onPreviewDenied, previewOnly = false }) {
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
  if (!open) return null;

  return <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
    <DialogContent
      className="flex max-h-[92dvh] min-w-0 flex-col overflow-hidden sm:max-w-3xl"
      onEscapeKeyDown={(event) => { if (busy) event.preventDefault(); }}
      onInteractOutside={(event) => { if (busy) event.preventDefault(); }}
    >
      <DialogHeader>
        <DialogTitle>{previewOnly ? 'Preview note template' : medicalSummaryCase ? 'Medical discharge summary' : 'New clinical note'}</DialogTitle>
        <DialogDescription>{patient.name} · {patient.code}{previewOnly ? ' · Local unsaved preview. This panel saves nothing.' : ''}</DialogDescription>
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
          : <NoteForm {...{ patient, encounterId, scope, controller, canWrite, draft, previewOnly, canPreviewTemplates, onPreviewDenied }} medicalSummary={Boolean(medicalSummaryCase)} />)}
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
    </DialogContent>
  </Dialog>;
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
