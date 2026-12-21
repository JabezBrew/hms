import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { copyBodyEditable, templateEditorDraft, templatePayload } from '../templateModel';
import { TemplateRevisionForm } from './TemplateRevisionForm';
import { templateSchema, validId } from '../model';
import { TemplateEvidence } from './TemplateEvidence';

export function TemplateRevisionDialog({ open, onClose, source, seedDraft, controller, canWrite, proposed = false, defaultNoteType = 'doctor_note' }) {
  const [form, setForm] = useState(() => {
    const draft = templateEditorDraft(source || seedDraft);
    const exactSource = proposed ? source : seedDraft;
    if (exactSource) return { ...draft, preserveSeedBody: true, seedBodyEdited: false, seedBodyReadOnly: !copyBodyEditable(exactSource.body_template), originalSeedBody: exactSource.body_template };
    return source ? draft : { ...draft, note_type: defaultNoteType };
  });
  const [review, setReview] = useState(null);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState(null);
  const readingPane = useRef(null);
  const message = error || controller.error;
  useLayoutEffect(() => {
    if (!open) return;
    const pane = readingPane.current;
    if (message || controller.saved) pane?.querySelector('[role="alert"][tabindex]')?.focus();
    else if (review) pane?.querySelector('#template-revision-confirmed')?.focus();
  }, [open, message, review, controller.saved]);
  const invalidSeed = Boolean(seedDraft && (source || !validId(seedDraft.id) || !validId(seedDraft.template_id) || templateSchema(seedDraft.body_template).kind === 'invalid'));
  const locked = invalidSeed || controller.busy || controller.unknown || Boolean(controller.saved) || !canWrite;
  const close = () => { if (!controller.busy) onClose(); };
  const prepare = () => {
    try {
      if (invalidSeed) throw new Error('This historical structure is read-only and cannot seed a new template.');
      const payload = templatePayload(form, source, crypto.randomUUID());
      if (proposed) {
        const { expected_version: _version, ...snapshot } = payload;
        setReview({ kind: 'templateProposal', source, payload: { action: 'propose', base_revision_id: source.current_revision_id, ...snapshot } });
      } else {
        setReview({ ...(seedDraft ? { copySource: { templateId: seedDraft.template_id, revisionId: seedDraft.id, version: seedDraft.version } } : {}), kind: source ? 'templateChange' : 'templateRecord', source, payload });
      }
      setConfirmed(false);
      setError(null);
    } catch (failure) { setError(failure.message); }
  };
  if (!open) return null;
  const usePrivate = form.visibility === 'private';
  const heading = proposed ? 'Draft a revision for review' : source ? 'Review template revision' : seedDraft ? (usePrivate ? 'Create private copy' : 'Create shared copy') : 'Create note template';
  return (
    <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
      <DialogContent className="flex max-h-[94dvh] min-w-0 flex-col gap-3 overflow-hidden p-4 sm:max-w-[min(48rem,calc(100%-2rem))] sm:px-6" onEscapeKeyDown={(event) => { if (controller.busy) event.preventDefault(); }} onInteractOutside={(event) => { if (controller.busy) event.preventDefault(); }}>
        <DialogHeader>
          <DialogTitle>{heading}</DialogTitle>
          <DialogDescription>{proposed ? 'The current revision stays available while this draft is reviewed.' : usePrivate ? 'The template is available to you and authorized administrators.' : 'Authorized clinical staff in this facility can use this template. Existing notes keep their saved revision.'}</DialogDescription>
        </DialogHeader>
        <div ref={readingPane} className="@container flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-1 [overflow-wrap:anywhere]">
          {seedDraft && !controller.saved && <Alert><AlertDescription>{usePrivate ? 'This private copy starts inactive.' : 'This creates a new template shared with authorized staff in your current facility, owned by you. It starts inactive; explicitly review its availability. The source revision remains unchanged.'}</AlertDescription></Alert>}
          {invalidSeed && <p role="alert">This historical content is read-only and cannot be copied.</p>}
          {controller.saved ? <>
            <Alert tabIndex={-1}><AlertDescription>{proposed ? 'Draft saved for review.' : 'Template revision saved. This is the original saved result; later changes may create another revision.'}</AlertDescription></Alert>
            {proposed ? <p>{controller.saved.proposal.title}</p> : <TemplateEvidence template={controller.saved.template} />}
            {controller.refreshFailed && <p role="alert">The save is confirmed, but the catalog could not refresh.</p>}
          </> : <>
            {controller.unknown && <Alert tabIndex={-1} variant="destructive"><AlertDescription>{controller.error}</AlertDescription></Alert>}
            {!source && <div className="flex items-center gap-3"><Checkbox id="template-private" checked={usePrivate} disabled={locked || Boolean(review) || seedDraft?.visibility === 'private'} onCheckedChange={(value) => setForm((old) => ({ ...old, visibility: value === true ? 'private' : 'facility_shared' }))} /><Label htmlFor="template-private">Private template</Label></div>}
            <TemplateRevisionForm {...{ form, setForm }} source={source || (invalidSeed ? seedDraft : null)} disabled={locked || Boolean(review)} />
            {(error || (!controller.unknown && controller.error)) && <Alert tabIndex={-1} variant="destructive"><AlertDescription>{error || controller.error}</AlertDescription></Alert>}
            {review && !controller.unknown && <section className="flex flex-col gap-3 rounded-xl border bg-secondary/40 p-4 text-sm">
              <p className="font-medium">{review.payload.title} · {proposed ? 'draft for review' : source ? `new revision ${source.version + 1}` : 'first revision'}</p>
              <p>{review.payload.is_active ? 'Available for new notes' : 'Inactive for new notes'}. {proposed ? 'Availability applies after publication.' : source ? 'Earlier revisions remain recorded.' : usePrivate ? 'Visible to you and authorized administrators.' : 'Authorized staff in this facility can select this template.'}</p>
              <div className="flex items-start gap-3"><Checkbox id="template-revision-confirmed" checked={confirmed} onCheckedChange={(value) => setConfirmed(value === true)} disabled={locked} /><Label htmlFor="template-revision-confirmed">I reviewed the complete template content and availability.</Label></div>
            </section>}
          </>}
        </div>
        <DialogFooter className="shrink-0 flex-row flex-wrap justify-end gap-2 border-t pt-3 [&_button]:h-auto [&_button]:whitespace-normal [&_button]:py-2">
          {controller.unknown ? <><Button type="button" variant="outline" disabled={controller.busy} onClick={() => controller.run(null, true)}>Check original template result</Button><Button type="button" disabled={controller.busy || !canWrite} onClick={() => controller.run()}>Retry exact template change</Button></> : !controller.saved && (review ? <><Button key="edit-template-review" type="button" variant="outline" disabled={locked} onClick={() => { setReview(null); setConfirmed(false); readingPane.current?.scrollTo?.({ top: 0 }); }}>Edit review</Button><Button key="save-template-review" type="button" disabled={locked || !confirmed} onClick={() => controller.run(review)}>{controller.busy ? 'Saving…' : proposed ? 'Save draft for review' : 'Save reviewed template'}</Button></> : <Button key="review-template" type="button" disabled={locked} onClick={prepare}>Review template before saving</Button>)}
          <Button type="button" variant="outline" disabled={controller.busy} onClick={close}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
