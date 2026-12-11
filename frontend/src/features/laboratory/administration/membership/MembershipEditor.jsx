import { useLayoutEffect, useRef, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { PageState } from '@/shared/components/page/PageState';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { isCurrentReadDenial } from '@/lib/api/v2/readDenials';
import { assertWriteRecoveryReadCurrent } from '@/lib/api/v2/writeUncertainty';
import { laboratoryCatalogApi } from '../api';
import { catalogKeys } from '../keys';
import { normalizeSearch, same } from '../model';
import { useCatalogRead } from '../useCatalogRead';
import { CatalogPagination } from '../components/CatalogDirectory';
import { membershipApi } from './api';
import { MembershipManifest, MembershipTable } from './MembershipEvidence';
import { MAX_PANEL_MEMBERS, membershipCommand, proposedMembership } from './model';

function AvailableTests({ access, onDenied, selected, onAdd, disabled }) {
  const [field, setField] = useState(''), [error, setError] = useState(null);
  const [paging, setPaging] = useState({ search: '', cursors: [undefined] });
  const page = paging.cursors.length - 1, cursor = paging.cursors[page];
  const params = { limit: 25, is_active: true, ...(paging.search ? { search: paging.search } : {}), ...(cursor ? { cursor } : {}) };
  const response = useCatalogRead({ access, queryKey: [...catalogKeys.page(access.scope, 'test', params), 'panel-member-choices'],
    read: signal => laboratoryCatalogApi.list('test', params, { signal }), onDenied });
  const search = event => {
    event.preventDefault();
    try { setPaging({ search: normalizeSearch(field), cursors: [undefined] }); setError(null); }
    catch (failure) { setError(failure.message); }
  };
  return <section className="grid min-w-0 gap-3" aria-label="Add laboratory tests">
    <form onSubmit={search} className="flex flex-wrap items-end gap-2">
      <div className="grid gap-1.5"><Label htmlFor="panel-member-search">Find an active test</Label><Input id="panel-member-search" value={field} onChange={event => setField(event.target.value)} /></div>
      <Button type="submit" variant="outline" disabled={response.isFetching}>Search</Button>
    </form>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {response.isFetching ? <PageState variant="loading" title="Finding active tests" fullHeight={false} /> : !response.current
      ? <PageState variant="error" title="Available tests could not be confirmed" fullHeight={false} action={() => response.refetch()} />
      : <>
        {response.value.data.length ? <Table aria-label="Available laboratory tests" selectionMode="none">
          <TableHeader><TableColumn id="test" isRowHeader>Test</TableColumn><TableColumn id="action"><span className="sr-only">Actions</span></TableColumn></TableHeader>
          <TableBody items={response.value.data}>{row => <TableRow id={row.id} textValue={row.name || row.code}>
            <TableCell className="min-w-36 max-w-72 whitespace-normal [overflow-wrap:anywhere]"><p>{row.name}</p><p className="font-mono text-xs text-muted-foreground">{row.code}</p></TableCell>
            <TableCell><Button type="button" size="sm" variant="outline" aria-label={`Add ${row.name}`}
              disabled={disabled || selected.has(row.id) || !row.is_active} onClick={() => { if (response.data.lease.isCurrent()) onAdd(row); }}>
              {selected.has(row.id) ? 'Added' : 'Add'}
            </Button></TableCell>
          </TableRow>}</TableBody>
        </Table> : <p className="text-sm text-muted-foreground">No matching active tests.</p>}
        <CatalogPagination label="Available tests pages" page={page} hasNext={response.value.page.has_next} busy={false}
          onPrevious={() => setPaging(old => ({ ...old, cursors: old.cursors.slice(0, -1) }))}
          onNext={() => setPaging(old => ({ ...old, cursors: [...old.cursors, response.value.page.next_cursor] }))} />
      </>}
  </section>;
}

function ConfirmationFields({ disabled, reason, setReason, consent, setConsent }) {
  return <>
    <div className="grid gap-2"><Label htmlFor="panel-membership-reason">Reason</Label><Textarea id="panel-membership-reason" value={reason}
      disabled={disabled} onChange={event => setReason(event.target.value)} rows={2} /></div>
    <label className="flex items-center gap-2 text-sm"><Checkbox checked={consent} disabled={disabled}
      onCheckedChange={value => setConsent(value === true)} />I reviewed the complete proposed membership.</label>
  </>;
}

function MembershipConfirmation({ draft, access, flow, onClose, reviewCurrent }) {
  const [reason, setReason] = useState(''), [consent, setConsent] = useState(false), [error, setError] = useState(null);
  const readCurrent = canReadReview(draft);
  const finished = ['saved', 'unknown', 'refused'].includes(flow.phase);
  const editable = readCurrent && access.canWrite && !flow.busy && !flow.blocked && !flow.retained;
  const canSave = editable && consent && Boolean(reason);
  const submit = event => {
    event.preventDefault();
    if (!canSave || !reviewCurrent()) return;
    try {
      const reviewed = draft.result.value;
      const body = membershipCommand(reviewed, reason, crypto.randomUUID());
      void flow.submit({ panelId: reviewed.panel.id, actorId: access.user.id, body, reviewed }, reviewCurrent);
    } catch (failure) { setError(failure.message); }
  };
  const lockDismissal = event => { if (flow.isDispatching()) event.preventDefault(); };
  const message = error || flow.message;
  return <Dialog open onOpenChange={open => { if (!open && !flow.isDispatching()) onClose(); }}>
    <DialogContent className="flex max-h-[92dvh] min-w-0 flex-col overflow-hidden sm:max-w-4xl" onCloseAutoFocus={event => { event.preventDefault(); draft.restoreFocus?.(); }}
      onEscapeKeyDown={lockDismissal} onPointerDownOutside={lockDismissal}>
      <DialogHeader><DialogTitle>Review complete panel membership</DialogTitle><DialogDescription>{readCurrent ? `${draft.result.value.panel.name} · Revision ${draft.result.value.panel.version}` : 'Refresh membership to review current tests.'}</DialogDescription></DialogHeader>
      <form onSubmit={submit} className="flex min-h-0 min-w-0 flex-col gap-4">
        <div className="min-h-0 space-y-4 overflow-y-auto pr-1">
          {readCurrent ? <MembershipManifest value={draft.result.value} /> : <p role="alert">The reviewed membership is no longer current.</p>}
          {!finished && <ConfirmationFields {...{ reason, setReason, consent, setConsent }} disabled={!editable} />}
          {message && <p className="text-sm text-destructive" role="alert">{message}</p>}
          {flow.phase === 'saved' && <p role="status">The membership request was recorded.</p>}
        </div>
        <DialogFooter><Button type="button" variant="outline" disabled={flow.busy} onClick={onClose}>{finished ? 'Close review' : 'Cancel'}</Button>
          {!finished && <Button type="submit" disabled={!canSave}>{flow.phase === 'saving' ? 'Saving membership' : 'Save membership'}</Button>}</DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

const canReadReview = draft => {
  try { if (!draft?.lease.isCurrent()) return false; assertWriteRecoveryReadCurrent(draft.result.response); return true; }
  catch { return false; }
};

export function MembershipEditor({ baseline, access, blocked, flow, onDenied, beginActivity, captureReturnFocus, refresh }) {
  const [selected, setSelected] = useState(() => new Map(baseline.members.map(({ facts }) => [facts.id, facts])));
  const [finding, setFinding] = useState(false), [draft, setDraft] = useState(null), [error, setError] = useState(null);
  const operation = useRef(null), currentDraft = useRef(null), release = useRef(null);
  useLayoutEffect(() => () => { operation.current?.abort(); currentDraft.current = null; release.current?.(); }, []);
  useLayoutEffect(() => { currentDraft.current = draft; }, [draft]);

  const review = async () => {
    if (blocked || operation.current || !access.currentWriteAllowed()) return;
    const lease = access.observation.capture(); if (!lease.isCurrent()) return;
    const restoreFocus = captureReturnFocus();
    const controller = new AbortController(); operation.current = controller; setFinding(true); setError(null);
    release.current = beginActivity();
    let opened = false;
    try {
      const desired = proposedMembership(baseline, selected.keys());
      const result = await membershipApi.preview(baseline.panel.id, desired, { signal: controller.signal });
      if (!controller.signal.aborted && lease.isCurrent() && access.currentWriteAllowed()) {
        if (!same(result.value.baseline_test_ids, baseline.baseline_test_ids)) throw new Error();
        flow.dismiss(); setDraft({ result, lease, restoreFocus }); opened = true;
      }
    } catch (failure) {
      if (!controller.signal.aborted && isCurrentReadDenial(failure)) onDenied();
      else if (!controller.signal.aborted && lease.isCurrent()) setError('The complete membership could not be confirmed. Refresh and review again.');
    } finally {
      if (!opened) { release.current?.(); release.current = null; }
      if (!controller.signal.aborted) setFinding(false);
      if (operation.current === controller) operation.current = null;
    }
  };

  const disabled = blocked || finding || Boolean(draft) || !access.canWrite;
  const available = selected.size < MAX_PANEL_MEMBERS;
  return <div className="grid min-w-0 gap-4">
    <p className="text-sm">{selected.size} {selected.size === 1 ? 'test' : 'tests'} in the proposed panel</p>
    <MembershipTable label="Proposed panel tests" rows={[...selected.values()]} disabled={disabled} onRemove={id => setSelected(old => {
      const next = new Map(old); next.delete(id); return next;
    })} />
    <AvailableTests {...{ access, onDenied, selected }} disabled={disabled || !available} onAdd={row => setSelected(old => {
      if (old.size >= MAX_PANEL_MEMBERS || old.has(row.id)) return old;
      const fromBaseline = baseline.members.find(({ facts }) => facts.id === row.id)?.facts;
      return new Map(old).set(row.id, fromBaseline || { ...row, specimen_type: null, result_unit: null });
    })} />
    {error && <Alert><AlertDescription>{error}</AlertDescription></Alert>}
    <div className="flex flex-wrap gap-2"><Button type="button" disabled={disabled} onClick={() => { void review(); }}>{finding ? 'Checking membership' : 'Review complete membership'}</Button>
      <Button type="button" variant="outline" disabled={finding || Boolean(draft)} onClick={refresh}>Refresh membership</Button></div>
    {draft && <MembershipConfirmation {...{ draft, access, flow }} reviewCurrent={() => currentDraft.current === draft && canReadReview(draft)}
      onClose={() => { if (!flow.isDispatching()) { setDraft(null); release.current?.(); release.current = null; } }} />}
  </div>;
}
