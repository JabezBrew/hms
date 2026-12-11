import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { PageState } from '@/shared/components/page/PageState';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { catalogKeys } from '../keys';
import { useCatalogRead } from '../useCatalogRead';
import { DefinitionChoice } from '../definitions/DefinitionFields';
import { definitionWriteBlocked } from '../definitions/api';
import { configurationApi } from './api';
import { actions, hoursInput, prepareConfiguration } from './model';

const availabilityOptions = [['inactive', 'Inactive'], ['active', 'Active']];
const estimateOptions = [['known', 'Set hours'], ['unknown', 'Unknown']];
const availability = value => value ? 'Active' : 'Inactive';
const turnaround = value => value === null ? 'Unknown' : `${value} hours`;

function ConfigurationValues({ input, before }) {
  const { action, input: body } = input;
  const previous = before?.definition;
  return <dl className="grid min-w-0 gap-2 text-sm [overflow-wrap:anywhere]">
    <div><dt className="text-muted-foreground">Code</dt><dd className="whitespace-pre-wrap">{previous?.code ?? body.code}</dd></div>
    {previous && <div><dt className="text-muted-foreground">Reviewed version</dt><dd className="font-mono">{previous.version}</dd></div>}
    {action === 'correct_test_turnaround'
      ? <><div><dt className="text-muted-foreground">Test</dt><dd>{previous.name}</dd></div><div><dt className="text-muted-foreground">Turnaround estimate</dt><dd>{turnaround(previous.turnaround_hours)} → {turnaround(body.turnaround_hours)}</dd></div></>
      : <div><dt className="text-muted-foreground">Panel name</dt><dd className="whitespace-pre-wrap">{previous ? `${previous.name} → ${body.name}` : body.name}</dd></div>}
    {action === 'create_panel' && <div><dt className="text-muted-foreground">Initial availability</dt><dd>{availability(body.is_active)}</dd></div>}
    <div><dt className="text-muted-foreground">Recorded reason</dt><dd className="whitespace-pre-wrap">{body.reason}</dd></div>
  </dl>;
}
export function ConfigurationReceipt({ receipt }) {
  return <div className="grid gap-3">
    <p className="text-sm">{receipt.revision.changed ? 'Configuration recorded' : 'Reviewed request recorded without a change'}</p>
    <ConfigurationValues input={receipt.reviewed_input} before={receipt.revision.before} />
    <p className="text-xs text-muted-foreground">Recorded {receipt.revision.recorded_at}</p>
  </div>;
}

function ConfigurationFields({ fields, setFields, action, before, disabled }) {
  const create = action === 'create_panel', estimate = action === 'correct_test_turnaround';
  const update = (key, event) => setFields(key, event.target.value);
  return <fieldset className="grid min-w-0 gap-4" disabled={disabled}>
    {before && <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{before.definition.name} · {before.definition.code}{estimate ? ` · Current estimate: ${turnaround(before.definition.turnaround_hours)}` : ''}</p>}
    {create && <div className="grid gap-1.5"><Label htmlFor="config-panel-code">Permanent panel code</Label><Input id="config-panel-code" value={fields.code} onChange={event => update('code', event)} required /></div>}
    {!estimate && <div className="grid gap-1.5"><Label htmlFor="config-panel-name">Panel name</Label><Input id="config-panel-name" value={fields.name} onChange={event => update('name', event)} required /></div>}
    {create && <DefinitionChoice label="Initial panel availability" value={fields.mode} onChange={value => setFields('mode', value)} options={availabilityOptions} disabled={disabled} required />}
    {estimate && <DefinitionChoice label="Turnaround estimate" value={fields.mode} onChange={value => setFields('mode', value)} options={estimateOptions} disabled={disabled} required />}
    {estimate && fields.mode === 'known' && <div className="grid gap-1.5"><Label htmlFor="config-turnaround-hours">Estimated hours</Label><Input id="config-turnaround-hours" inputMode="numeric" value={fields.hours} onChange={event => update('hours', event)} required /></div>}
    <div className="grid gap-1.5"><Label htmlFor="config-catalog-reason">Reason</Label><Input id="config-catalog-reason" value={fields.reason} onChange={event => update('reason', event)} required /></div>
  </fieldset>;
}
function reviewedBody(action, before, fields) {
  const base = { client_request_id: crypto.randomUUID(), reason: fields.reason };
  if (action === 'create_panel') {
    if (!['active', 'inactive'].includes(fields.mode)) throw new Error('Choose initial availability.');
    return { ...base, code: fields.code, name: fields.name, is_active: fields.mode === 'active' };
  }
  const expected_version = before.definition.version;
  if (action === 'correct_panel_name') return { ...base, expected_version, name: fields.name };
  if (!['known', 'unknown'].includes(fields.mode)) throw new Error('Choose estimated hours or Unknown.');
  return { ...base, expected_version, turnaround_hours: fields.mode === 'unknown' ? null : hoursInput(fields.hours) };
}

export function ConfigurationEditor({ selection, access, flow, open, onClose, onDone, onDenied, captureReturnFocus }) {
  const { action, kind, id, lease } = selection;
  const [fields, setFields] = useState({ code: '', name: '', reason: '', mode: '', hours: '' });
  const [review, setReview] = useState(null), [consent, setConsent] = useState(false), [error, setError] = useState(null), [finishing, setFinishing] = useState(false);
  const draft = useRef(0), opener = useRef(null);
  const baseline = useCatalogRead({ access, queryKey: [...catalogKeys.all(access.scope), 'configuration', kind, hashQueryValue(id || 'new')],
    read: signal => configurationApi.current(kind, id, { signal }), onDenied, enabled: Boolean(id && open && !flow.locked) });
  const ready = access.readReady && lease.isCurrent() && (!id || (baseline.current && !baseline.isFetching));
  const reviewCurrent = ready && review?.lease.isCurrent() && (!id || review.before === baseline.value);
  const locked = flow.dismissalLocked() || finishing;
  const canPrepare = ready && access.canWrite && !flow.locked && !definitionWriteBlocked();
  function update(key, value) {
    draft.current++;
    setFields(old => ({ ...old, [key]: value }));
    setReview(null); setConsent(false); setError(null);
  }
  async function prepare(event) {
    event.preventDefault();
    if (!canPrepare || !access.currentWriteAllowed() || definitionWriteBlocked()) return;
    const proof = id ? baseline.data.lease : lease, epoch = ++draft.current;
    setReview(null); setConsent(false); setError(null);
    try {
      const before = id ? baseline.value : null;
      const command = await prepareConfiguration(action, before, reviewedBody(action, before, fields), access.user.id);
      if (draft.current === epoch && proof.isCurrent() && access.currentWriteAllowed() && !definitionWriteBlocked()) setReview({ command, lease: proof, before });
    } catch (error) {
      if (draft.current === epoch && proof.isCurrent()) setError(error.message);
    }
  }
  function confirm() {
    if (reviewCurrent && consent && access.currentWriteAllowed() && !definitionWriteBlocked()) void flow.submit(review.command);
  }
  function close() {
    if (locked) return;
    draft.current++;
    setReview(null); setConsent(false); flow.cancelRead(); onClose();
  }
  async function done() {
    if (locked || flow.currentBusy() || !flow.currentSaved()) return;
    setFinishing(true);
    try { await onDone(); }
    catch { setError('The request is recorded. Refresh current catalog values before another change.'); }
    finally { setFinishing(false); }
  }
  return <Dialog open={open} onOpenChange={next => { if (!next) close(); }}>
    <DialogContent className="flex max-h-[92dvh] min-w-0 flex-col overflow-hidden sm:max-w-2xl"
      onOpenAutoFocus={() => { opener.current = captureReturnFocus(); }} onCloseAutoFocus={event => { event.preventDefault(); opener.current?.(); }}
      onEscapeKeyDown={event => { if (locked) event.preventDefault(); }} onInteractOutside={event => { if (locked) event.preventDefault(); }}>
      <DialogHeader><DialogTitle>{actions[action]}</DialogTitle><DialogDescription>{action === 'correct_test_turnaround' ? 'Set the expected turnaround for this test in hours.' : 'Review the panel identity and name.'}</DialogDescription></DialogHeader>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto pr-1">
        {flow.phase === 'saved' && (flow.saved ? <ConfigurationReceipt receipt={flow.saved} /> : <p role="status">Configuration recorded. Refresh the catalog to finish.</p>)}
        {flow.unknown && <div className="grid gap-3">
          <Button type="button" variant="outline" disabled={!access.canRecover || flow.busy} onClick={() => { void flow.recover(); }}>Check original configuration result</Button>
          {flow.original && <><ConfigurationReceipt receipt={flow.original} /><Button type="button" disabled={!access.canRecover || flow.busy} onClick={() => { void flow.acknowledgeOriginal(); }}>Accept original configuration result</Button></>}
        </div>}
        {!flow.locked && (ready ? <form id="catalog-configuration-form" onSubmit={prepare} className="grid gap-4">
          <ConfigurationFields fields={fields} setFields={update} {...{ action }} before={baseline.value} disabled={!canPrepare} />
          {reviewCurrent && <section aria-label="Exact configuration review" className="grid gap-3 rounded-lg border p-4">
            <ConfigurationValues input={review.command.input} before={review.before} />
            <label className="flex items-start gap-2"><Checkbox checked={consent} onCheckedChange={value => setConsent(value === true)} aria-label="I reviewed this exact catalog configuration" /><span>I reviewed this exact configuration.</span></label>
          </section>}
        </form> : baseline.isFetching && lease.isCurrent()
          ? <PageState variant="loading" title="Confirming catalog configuration" fullHeight={false} />
          : <PageState variant="error" title="Catalog configuration unavailable" fullHeight={false} action={id && lease.isCurrent() ? () => baseline.refetch() : undefined} />)}
        {flow.phase === 'writing' && <p role="status">Recording configuration…</p>}
        {(error || flow.error) && <p role="alert" className="mt-3 text-sm text-destructive">{error || flow.error}</p>}
        {!access.canWrite && access.requestReauthentication && <Button type="button" variant="outline" className="mt-3" disabled={flow.busy} onClick={access.requestReauthentication}>Confirm current credentials</Button>}
      </div>
      <DialogFooter className="shrink-0 flex-wrap gap-2 border-t pt-4">
        {!flow.locked && <Button type="submit" form="catalog-configuration-form" variant="outline" disabled={!canPrepare}>Review configuration</Button>}
        {!flow.locked && reviewCurrent && <Button type="button" disabled={!consent || !canPrepare} onClick={confirm}>Confirm configuration</Button>}
        {flow.phase === 'saved' && <Button type="button" disabled={locked || !access.readReady} onClick={() => { void done(); }}>Refresh catalog and finish</Button>}
        <Button type="button" variant="outline" disabled={locked} onClick={close}>Close configuration</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
