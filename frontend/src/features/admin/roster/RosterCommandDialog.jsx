import { useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { rosterCommandRecoveryCandidate } from '@/lib/api/v2/writeUncertainty';
import { rosterApi } from './api';
import { isRosterDenial, rosterKey } from './queries';
import { DutyTypeTable, RosterTable } from './RosterControls';
import { shiftTime } from './model';

const titles = {
  create_duty_type: 'Review duty type', create_entry: 'Review draft shift', publish: 'Review publication', override_entry: 'Review coverage change',
  create_team: 'Review named team', add_membership: 'Review roster membership', end_membership: 'Review membership end', apply_team_plan: 'Review team roster drafts', cancel_team_draft: 'Review whole team draft cancellation', amend_team_coverage: 'Review team coverage amendment',
};
const recordedActions = {
  create_duty_type: 'Duty type created', create_entry: 'Draft shift assigned', publish: 'Shifts published', override_entry: 'Coverage changed',
  create_team: 'Team created', add_membership: 'Membership recorded', end_membership: 'Membership ended', apply_team_plan: 'Team shifts drafted', cancel_team_draft: 'Team draft cancelled', amend_team_coverage: 'Team coverage amended',
};

export function RosterReceipt({ receipt }) {
  const { result } = receipt;
  return <div className="grid min-w-0 grid-cols-1 gap-2">
    <p className="text-sm">{recordedActions[result.action]} · <time dateTime={receipt.recorded_at}>{shiftTime(receipt.recorded_at)} UTC</time></p>
    {result.duty_type && <DutyTypeTable rows={[result.duty_type]} />}
    {result.team && <p>{result.team.name} · {result.team.code}</p>}
    {result.membership && <p>{result.membership.practitioner_name} · {result.membership.effective_from} through {result.membership.effective_through ?? 'ongoing'}</p>}
    {(result.entries || result.entry) && <RosterTable rows={result.entries ?? [result.entry]} label="Saved roster result" showStatus />}
    {result.skipped?.length > 0 && <p>Existing shifts skipped ({result.skipped.length})</p>}
  </div>;
}

export function RosterRecovery({ scope, departmentId, onDenied }) {
  const current = useScopedNotifications(scope);
  const active = useRef(null);
  const [state, setState] = useState({});
  useLayoutEffect(() => () => active.current?.abort(), []);
  const check = async () => {
    if (active.current) return;
    const lease = current();
    if (!lease.isCurrent()) return;
    const operation = new AbortController();
    active.current = operation;
    setState({ busy: true });
    const live = () => !operation.signal.aborted && lease.isCurrent();
    try {
      const id = await rosterCommandRecoveryCandidate(departmentId);
      if (!live()) return;
      if (!id) {
        setState({ error: 'No single pending roster request was found for this department.' });
        return;
      }
      const receipt = await rosterApi.receipt(departmentId, id, operation.signal);
      if (live()) setState({ receipt });
    } catch (error) {
      if (!live()) return;
      if (isRosterDenial(error)) onDenied();
      else setState({ error: 'The original roster result could not be confirmed.' });
    } finally {
      if (active.current === operation) active.current = null;
    }
  };
  return <div className="grid min-w-0 grid-cols-1 gap-3 rounded-xl border p-4">
    <Button type="button" variant="outline" className="justify-self-start" disabled={state.busy} onClick={check}>Find original roster result</Button>
    {state.receipt && <><p role="status">Original roster result confirmed. Acknowledge it in the recovery notice.</p><RosterReceipt receipt={state.receipt} /></>}
    {state.error && <p role="status">{state.error}</p>}
  </div>;
}

export function RosterCommandDialog({ scope, command, canWrite, mayRetry, restoreFocus, onClose, onDenied }) {
  const client = useQueryClient();
  const current = useScopedNotifications(scope);
  const active = useRef(null);
  const closing = useRef(false);
  const [state, setState] = useState({});
  const feedback = useRef(null);
  useLayoutEffect(() => {
    if (state.error || state.receipt) feedback.current?.scrollIntoView?.({ block: 'nearest' });
  }, [state.error, state.receipt]);
  useLayoutEffect(() => () => active.current?.abort(), []);
  const refresh = () => {
    for (const purpose of ['duty-types', 'entries', 'on-duty', 'teams', 'memberships']) {
      void client.invalidateQueries({ queryKey: rosterKey(scope, purpose, command.departmentId) });
    }
  };

  const run = async action => {
    const recover = action === 'recover';
    const allowed = recover || (action === 'retry' ? state.retryable && mayRetry : canWrite);
    if (active.current || !allowed) return;
    const lease = current();
    if (!lease.isCurrent()) return;
    const operation = new AbortController();
    active.current = operation;
    setState(previous => ({ ...previous, busy: true, error: null }));
    const live = () => !operation.signal.aborted && lease.isCurrent();
    try {
      const receipt = recover
        ? await rosterApi.receipt(command.departmentId, command.body.client_request_id, operation.signal, command)
        : await rosterApi.write(command, operation.signal);
      if (!live()) return;
      setState({ receipt, recovered: recover });
      refresh();
    } catch (error) {
      if (!live()) return;
      if (isRosterDenial(error)) onDenied();
      else if (recover) setState({ unknown: true, retryable: error?.status === 404, error: 'The original roster result could not be confirmed.' });
      else if (error?.status >= 400 && error.status < 500 && !String(error.data?.error?.code || '').endsWith('_unconfirmed')) {
        if (error.status === 409) refresh();
        setState({ rejected: true, error: error.status === 409 ? 'The roster changed or conflicts with another shift. Review current coverage before submitting again.' : 'The roster change was declined. Review the inputs and try again.' });
      } else setState({ unknown: true, error: 'The roster change may have been saved. Check its original result.' });
    } finally {
      if (active.current === operation) active.current = null;
    }
  };

  const close = () => {
    if (active.current) return;
    closing.current = true;
    if (state.receipt) command.onSaved?.();
    onClose();
  };

  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="flex max-h-[92dvh] w-[calc(100%-2rem)] min-w-0 flex-col overflow-hidden p-4 [overflow-wrap:anywhere] sm:max-w-3xl sm:p-6"
      onCloseAutoFocus={event => { if (closing.current) { event.preventDefault(); restoreFocus(); } }}
      onEscapeKeyDown={event => { if (state.busy) event.preventDefault(); }}
      onInteractOutside={event => { if (state.busy) event.preventDefault(); }}>
      <DialogHeader><DialogTitle>{titles[command.action]}</DialogTitle><DialogDescription>{command.departmentName}</DialogDescription></DialogHeader>
      <div className="-m-1 grid min-h-0 grid-cols-1 gap-3 overflow-y-auto p-1">
        {state.receipt ? <>
          <p ref={feedback} role="status">{state.recovered ? 'Original roster result confirmed. Acknowledge it in the recovery notice.' : 'Roster change saved.'}</p>
          <RosterReceipt receipt={state.receipt} />
        </> : command.evidence}
        {state.error && <div ref={feedback}><Alert variant="destructive"><AlertDescription>{state.error}</AlertDescription></Alert></div>}
      </div>
      <DialogFooter className="shrink-0 flex-wrap">
        <Button type="button" variant="outline" disabled={state.busy} onClick={close}>{state.receipt ? 'Done' : 'Back'}</Button>
        {state.unknown && <Button type="button" disabled={state.busy} onClick={() => run('recover')}>Check original result</Button>}
        {state.unknown && state.retryable && <Button type="button" disabled={state.busy || !mayRetry} onClick={() => run('retry')}>Retry unchanged roster change</Button>}
        {!state.receipt && !state.unknown && !state.rejected && <Button type="button" disabled={state.busy || !canWrite} onClick={() => run('write')}>Confirm roster change</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
