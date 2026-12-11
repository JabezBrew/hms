import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { assertWriteRecoveryReadCurrent } from '@/lib/api/v2/writeUncertainty';
import { isCurrentReadDenial } from '@/lib/api/v2/readDenials';
import { same } from '../model';
import { DefinitionChoice, DefinitionField } from './DefinitionFields';
import { DefinitionReceipt, DefinitionValues } from './DefinitionEvidence';
import { currentDefinitionRead, definitionApi, definitionWriteBlocked } from './api';
import { correctionFields, exactJson, prepareCommand, SCALARS } from './model';

const labels = { name: 'Name', category: 'Category', specimen_type: 'Specimen type', result_unit: 'Result unit' };
const initialFields = selection => ({ code: '', availability: '', reason: '',
  ...Object.fromEntries(SCALARS.map(key => [key, selection.action === 'create' ? '' : { mode: 'keep', value: selection.before[key] ?? '' }])) });
export function ExactDefinitionIntent({ command }) {
  const { input } = command, values = input.action === 'create' ? input.input : input.input.changes;
  return <section aria-label="Exact normalized test definition review" className="flex min-w-0 flex-col gap-4 rounded-xl border bg-muted/20 p-4">
    <p className="font-medium">{input.action === 'create' ? 'Create a custom test' : 'Correct the reviewed test'}</p>
    {input.action === 'correct' && <DefinitionValues value={command.before} />}
    <dl className="flex min-w-0 flex-col gap-3 text-sm">{input.action === 'create' && <div><dt className="text-muted-foreground">Permanent code</dt><dd className="font-mono [overflow-wrap:anywhere]">{values.code}</dd></div>}{SCALARS.filter(key => Object.hasOwn(values, key)).map(key => <div key={key}><dt className="text-muted-foreground">{labels[key]}</dt><dd className="whitespace-pre-wrap [overflow-wrap:anywhere]">{values[key] === null ? input.action === 'correct' ? 'Clear recorded value' : 'Not recorded' : values[key]}</dd></div>)}</dl>
    {input.action === 'create' ? <p>Initial availability: <strong>{values.is_active ? 'Active' : 'Inactive'}</strong></p> : <p>Omitted fields and availability stay unchanged. Accepted orders and results retain their recorded definitions.</p>}
    <p className="text-sm">Recorded reason</p><pre className="whitespace-pre-wrap break-all rounded-md border bg-background p-3 text-sm">{JSON.stringify(input.input.reason)}</pre>
    <p className="font-mono text-xs [overflow-wrap:anywhere]">Request {input.input.client_request_id}</p>
  </section>;
}
export function DefinitionReviewDialog({ selection, open, onClose, access, flow, onDenied, onDone, captureReturnFocus }) {
  const [fields, setFields] = useState(() => initialFields(selection)), [review, setReview] = useState(null), [consent, setConsent] = useState(false), [error, setError] = useState(null), [preparing, setPreparing] = useState(false), [finishing, setFinishing] = useState(false);
  const latestFields = useRef(fields);
  const operation = useRef(null), generation = useRef(0), mounted = useRef(false), restoreFocus = useRef(null), errorFocus = useRef(null), finishingNow = useRef(false);
  const writeBlocked = definitionWriteBlocked();
  const invalidate = () => { generation.current++; setReview(null); setConsent(false); };
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; operation.current?.abort(); operation.current = null; }; }, []);
  useLayoutEffect(() => { if (!flow.locked) { generation.current++; setReview(null); setConsent(false); } }, [access.observation.lifetimeScope, access.canWrite, flow.locked, writeBlocked]);
  useLayoutEffect(() => { if (error || flow.error) errorFocus.current?.focus(); }, [error, flow.error]);
  const busy = preparing || flow.busy || finishing;
  const change = (key, value) => { if (flow.currentLocked() || operation.current) return; latestFields.current = { ...latestFields.current, [key]: value }; setFields(latestFields.current); invalidate(); setError(null); };
  const prepare = async event => {
    event.preventDefault(); if (!mounted.current || operation.current || flow.currentLocked() || !access.currentWriteAllowed() || definitionWriteBlocked()) return;
    const lease = access.observation.capture(); if (!lease.isCurrent()) return;
    const snapshot = structuredClone(latestFields.current), epoch = ++generation.current, controller = new AbortController(); operation.current = controller;
    setPreparing(true); setReview(null); setConsent(false); setError(null);
    try {
      let before = null;
      if (selection.action === 'correct') {
        const current = await definitionApi.current(selection.before.id, { signal: controller.signal });
        assertWriteRecoveryReadCurrent(current.response);
        if (!currentDefinitionRead(current.value) || !same(current.value, selection.before)) throw new Error('The definition changed. Close, refresh its current state and review again.');
        before = current.value;
      }
      const requestId = crypto.randomUUID(), input = selection.action === 'create'
        ? { client_request_id: requestId, code: snapshot.code, ...Object.fromEntries(SCALARS.map(key => [key, snapshot[key]])), is_active: snapshot.availability === 'active', reason: snapshot.reason }
        : { client_request_id: requestId, expected_version: before.version, changes: correctionFields(snapshot), reason: snapshot.reason };
      if (selection.action === 'create' && !['active', 'inactive'].includes(snapshot.availability)) throw new Error('Choose the initial availability explicitly.');
      const command = await prepareCommand({ action: selection.action, input, subjectId: before?.id, before }, access.user.id);
      if (!controller.signal.aborted && operation.current === controller && mounted.current && epoch === generation.current && lease.isCurrent() && access.currentWriteAllowed() && !definitionWriteBlocked()) setReview({ command, lease, epoch, sourceFields: exactJson(snapshot) });
    } catch (failure) {
      if (!controller.signal.aborted && operation.current === controller && mounted.current) {
        if (isCurrentReadDenial(failure)) onDenied();
        else if (lease.isCurrent()) setError(failure.message || 'The definition review could not be prepared.');
      }
    } finally { if (operation.current === controller) { operation.current = null; if (mounted.current) setPreparing(false); } }
  };
  const confirm = () => {
    if (!review || !consent || busy || flow.currentLocked() || review.epoch !== generation.current || !review.lease.isCurrent() || !access.currentWriteAllowed() || definitionWriteBlocked() || review.sourceFields !== exactJson(latestFields.current)) return;
    void flow.submit(review.command);
  };
  const close = () => { if (flow.dismissalLocked() || finishingNow.current) return; flow.cancelRead(); operation.current?.abort(); operation.current = null; setPreparing(false); invalidate(); onClose(); };
  const done = async () => { if (!mounted.current || operation.current || flow.currentBusy() || finishingNow.current || !flow.currentSaved()) return; finishingNow.current = true; setFinishing(true); try { await onDone(); } finally { finishingNow.current = false; if (mounted.current) setFinishing(false); } };
  return <Dialog open={open} onOpenChange={next => { if (!next) close(); }}><DialogContent className="flex max-h-[92dvh] min-w-0 flex-col overflow-hidden sm:max-w-2xl" onOpenAutoFocus={() => { restoreFocus.current = captureReturnFocus(); }} onCloseAutoFocus={event => { event.preventDefault(); restoreFocus.current?.(); restoreFocus.current = null; }} onEscapeKeyDown={event => { if (flow.dismissalLocked() || finishingNow.current) event.preventDefault(); }} onInteractOutside={event => { if (flow.dismissalLocked() || finishingNow.current) event.preventDefault(); }}>
    <DialogHeader><DialogTitle>{selection.action === 'create' ? 'Review custom test creation' : 'Review test definition correction'}</DialogTitle><DialogDescription>Review scalar definitions for future orders. Availability changes and panel membership remain separate.</DialogDescription></DialogHeader>
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto pr-1">
      {!access.readReady ? <p role="status">Confirming current access. Earlier review values stay hidden.</p> : flow.unknown ? <div className="flex min-w-0 flex-col gap-4"><p role="alert">The definition outcome is unknown. Current state, history and a missing original receipt cannot confirm this request.</p>{flow.original && <DefinitionReceipt value={flow.original} />}<Button type="button" variant="outline" disabled={busy || !access.canRecover} onClick={() => { void flow.recover(); }}>Check exact original definition result</Button>{flow.original && <Button type="button" disabled={busy || !access.canRecover} onClick={() => { void flow.acknowledgeOriginal(); }}>Accept this original definition result</Button>}</div>
        : flow.phase === 'saved' ? <div className="flex flex-col gap-4"><p role="status">Definition request confirmed.</p>{flow.saved ? <DefinitionReceipt value={flow.saved} /> : <p>Refresh current records before another change.</p>}</div>
          : <form id="test-definition-review" noValidate onSubmit={prepare} className="flex min-w-0 flex-col gap-5">
            {selection.action === 'create' ? <DefinitionField label="Permanent test code" value={fields.code} onChange={value => change('code', value)} disabled={busy} required description="The reviewed code uses uppercase ASCII and stays permanent after creation." /> : <p className="whitespace-pre-wrap font-mono text-sm [overflow-wrap:anywhere]">Permanent code {selection.before.code} · catalog version {selection.before.version}</p>}
            {SCALARS.map(key => selection.action === 'create' ? <DefinitionField key={key} label={labels[key]} value={fields[key]} onChange={value => change(key, value)} disabled={busy} required={['name', 'specimen_type'].includes(key)} /> : <fieldset key={key} className="flex min-w-0 flex-col gap-3 rounded-lg border p-4"><legend className="px-1 text-sm font-medium">{labels[key]}</legend><DefinitionChoice label={`${labels[key]} correction`} value={fields[key].mode} onChange={mode => change(key, { ...fields[key], mode })} disabled={busy} options={[['keep', 'Keep current'], ['set', 'Set reviewed value'], ...(['category', 'result_unit'].includes(key) ? [['clear', 'Clear recorded value']] : [])]} />{fields[key].mode === 'set' && <DefinitionField label={`New ${labels[key].toLowerCase()}`} value={fields[key].value} onChange={value => change(key, { mode: 'set', value })} disabled={busy} required={['name', 'specimen_type'].includes(key)} />}</fieldset>)}
            {selection.action === 'create' && <DefinitionChoice label="Initial availability" value={fields.availability} onChange={value => change('availability', value)} options={[['inactive', 'Inactive'], ['active', 'Active']]} disabled={busy} required description="Choose explicitly; later availability uses its own reviewed command." />}
            <DefinitionField label="Definition review reason" value={fields.reason} onChange={value => change('reason', value)} disabled={busy} required />
            {review?.lease.isCurrent() && <><ExactDefinitionIntent command={review.command} /><label className="flex items-start gap-3 text-sm"><Checkbox checked={consent} disabled={busy} onCheckedChange={value => setConsent(value === true)} aria-label="I reviewed this exact test definition request" /><span>I reviewed the permanent identity, catalog version, changed fields, availability and reason.</span></label></>}
          </form>}
      {writeBlocked && !flow.locked && <p role="status">Resolve the current recovery notice before preparing another definition request.</p>}
      {(error || flow.error) && <p ref={errorFocus} tabIndex={-1} role="alert" className="mt-4 text-sm text-destructive">{error || flow.error}</p>}
      {!access.canWrite && access.requestReauthentication && <Button type="button" variant="outline" className="mt-4" disabled={busy} onClick={access.requestReauthentication}>Confirm current credentials</Button>}
    </div>
    <DialogFooter className="shrink-0 flex-wrap gap-2 border-t pt-4">{!flow.locked && <Button type="submit" form="test-definition-review" variant="outline" disabled={busy || writeBlocked || !access.canWrite}>Refresh and review definition</Button>}{review?.lease.isCurrent() && !flow.locked && <Button type="button" disabled={busy || writeBlocked || !consent || !access.canWrite} onClick={confirm}>Confirm exact definition request</Button>}{flow.phase === 'saved' && <Button type="button" disabled={busy || !access.readReady} onClick={() => { void done(); }}>Refresh definitions and finish</Button>}<Button type="button" variant="outline" disabled={flow.dismissalLocked() || finishing} onClick={close}>Close definition review</Button></DialogFooter>
  </DialogContent></Dialog>;
}
