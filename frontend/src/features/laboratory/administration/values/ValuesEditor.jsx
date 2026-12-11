import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { definitionWriteBlocked } from '../definitions/api';
import { parsePrice, prepareValues, priceInput } from './model';
import { ValuesDisplay, ValuesFields, ValuesReceipt } from './ValuesFields';

export function ValuesEditor({ selection, baseline, access, flow, open, onClose, onDone, captureReturnFocus }) {
  const { before, lease } = selection, formId = useId();
  const [draft, setDraft] = useState(() => ({ price: priceInput(before.values.list_price), reason: '',
    ranges: before.values.reference_ranges.map(row => ({ ...row, key: crypto.randomUUID() })) }));
  const [review, setReview] = useState(null), [consent, setConsent] = useState(false);
  const [error, setError] = useState(null), [finishing, setFinishing] = useState(false);
  const edit = useRef(0), opener = useRef(null), reviewHeading = useRef(null);
  useLayoutEffect(() => {
    if (review) reviewHeading.current?.focus();
  }, [review]);
  const ready = access.readReady && baseline.current && !baseline.isFetching && lease.isCurrent() && before === baseline.value;
  const canPrepare = ready && access.canWrite && !flow.locked && !definitionWriteBlocked();
  const locked = flow.dismissalLocked() || finishing;

  function update(key, value) {
    edit.current++;
    setDraft(old => ({ ...old, [key]: value }));
    setReview(null); setConsent(false); setError(null);
  }
  async function prepare(event) {
    event.preventDefault();
    if (!canPrepare || !access.currentWriteAllowed()) return;
    const epoch = ++edit.current, proof = access.observation.capture();
    setReview(null); setConsent(false); setError(null);
    try {
      const command = await prepareValues(before, {
        client_request_id: crypto.randomUUID(), expected_version: before.version, reason: draft.reason,
        values: { list_price: parsePrice(draft.price), reference_ranges: draft.ranges.map(
          ({ label, lower, upper, unit, source_citation }) => ({ label, lower: lower || null, upper: upper || null, unit, source_citation })) },
      }, access.user.id);
      if (edit.current === epoch && proof.isCurrent() && lease.isCurrent() && access.currentWriteAllowed() && !definitionWriteBlocked()) setReview(command);
    } catch (failure) {
      if (edit.current === epoch && proof.isCurrent() && lease.isCurrent()) setError(failure.message);
    }
  }
  function close() {
    if (locked) return;
    edit.current++;
    setReview(null); setConsent(false); flow.cancelRead(); onClose();
  }
  async function done() {
    if (locked || flow.currentBusy() || !flow.currentSaved()) return;
    setFinishing(true);
    try { await onDone(); }
    catch { setError('The request is recorded. Refresh the catalogue to finish.'); }
    finally { setFinishing(false); }
  }
  return <Dialog open={open} onOpenChange={next => { if (!next) close(); }}>
    <DialogContent className="flex max-h-[92dvh] min-w-0 flex-col overflow-hidden sm:max-w-2xl"
      onOpenAutoFocus={() => { opener.current = captureReturnFocus(); }}
      onCloseAutoFocus={event => { event.preventDefault(); opener.current?.(); }}
      onEscapeKeyDown={event => { if (locked) event.preventDefault(); }}
      onInteractOutside={event => { if (locked) event.preventDefault(); }}>
      <DialogHeader><DialogTitle>Edit catalogue values</DialogTitle>
        <DialogDescription>Review the proposed values against version {before.version}.</DialogDescription>
      </DialogHeader>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto pr-1">
        {flow.phase === 'saved' && (flow.saved ? <ValuesReceipt receipt={flow.saved} /> : <p role="status">Catalogue values recorded.</p>)}
        {flow.unknown && <div className="grid gap-3">
          <Button type="button" variant="outline" disabled={!access.canRecover || flow.busy} onClick={() => { void flow.recover(); }}>Check original catalogue values</Button>
          {flow.original && <><ValuesReceipt receipt={flow.original} /><Button type="button" disabled={!access.canRecover || flow.busy}
            onClick={() => { void flow.acknowledgeOriginal(); }}>Accept original catalogue values</Button></>}
        </div>}
        {!flow.locked && <form id={formId} onSubmit={prepare} className="grid gap-4">
          {!ready && <p role="status" className="text-sm">The reviewed version is unavailable. Close and reopen the editor once current values are visible.</p>}
          <ValuesFields kind={before.kind} testName={selection.testName} draft={draft} update={update} disabled={!canPrepare} />
          {ready && review && <section aria-labelledby="catalogue-values-review" className="grid gap-3 rounded-lg border p-4">
            <h3 id="catalogue-values-review" ref={reviewHeading} tabIndex={-1} className="font-medium">Proposed catalogue values</h3>
            <ValuesDisplay kind={before.kind} value={review.input.input.values} />
            <dl className="text-sm [overflow-wrap:anywhere]"><dt className="text-muted-foreground">Reason</dt><dd>{review.input.input.reason}</dd></dl>
            <label className="flex items-start gap-2 text-sm"><Checkbox checked={consent} onCheckedChange={value => setConsent(value === true)}
              aria-label="I reviewed these exact catalogue values" /><span>I reviewed these exact catalogue values.</span></label>
          </section>}
        </form>}
        {flow.phase === 'writing' && <p role="status">Recording catalogue values…</p>}
        {(error || flow.error) && <p role="alert" className="mt-3 text-sm text-destructive">{error || flow.error}</p>}
        {!access.canWrite && access.requestReauthentication && <Button type="button" variant="outline" className="mt-3"
          disabled={flow.busy} onClick={access.requestReauthentication}>Confirm current credentials</Button>}
      </div>
      <DialogFooter className="shrink-0 flex-wrap gap-2 border-t pt-4">
        {!flow.locked && <Button type="submit" form={formId} variant="outline" disabled={!canPrepare}>Review catalogue changes</Button>}
        {!flow.locked && review && <Button type="button" disabled={!canPrepare || !consent}
          onClick={() => { if (canPrepare && consent && access.currentWriteAllowed()) void flow.submit(review); }}>Save catalogue values</Button>}
        {flow.phase === 'saved' && <Button type="button" disabled={locked || !access.readReady} onClick={() => { void done(); }}>Refresh catalogue and finish</Button>}
        <Button type="button" variant="outline" disabled={locked} onClick={close}>Close catalogue values</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
