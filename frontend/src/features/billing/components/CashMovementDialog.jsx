import { useId, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { currentNetworkPrincipal } from '@/lib/api/v2/networkAccessGuard';
import { acknowledgeWriteReview, cashMovementRecoveryCandidate } from '@/lib/api/v2/writeUncertainty';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { keyWith } from '@/shared/lib/queryKeys';
import { billingKeys } from '@/hooks/useBillingQueries';
import { cashMovementApi } from '../api/cashMovements';

const TYPES = {
  float_in: 'Float in', float_out: 'Float out', cash_drop: 'Cash drop',
  expense: 'Expense', adjustment: 'Adjustment',
};

function amountInMinorUnits(value) {
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(value)) return 0;
  const [units, cents = ''] = value.split('.');
  return Number(units) * 100 + Number(cents.padEnd(2, '0'));
}

function isUnknown(error) {
  return Boolean(error && (error.status === 0 || error.status >= 500
    || error.data?.error?.code?.endsWith('_unconfirmed') || error.status == null));
}

function MovementLedger({ rows }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">No cash movements.</p>;
  return (
    <ul className="divide-y rounded-lg border" aria-label="Cash movement ledger">
      {rows.map((row) => (
        <li key={row.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 p-3 text-sm">
          <div className="min-w-0">
            <p className="font-medium">{TYPES[row.movement_type]}</p>
            <time className="text-xs text-muted-foreground" dateTime={row.recorded_at}>
              {new Date(row.recorded_at).toLocaleString('en-GH')}
            </time>
            {row.reference ? <p className="break-words">{row.reference}</p> : null}
            {row.notes ? <p className="whitespace-pre-wrap break-words">{row.notes}</p> : null}
          </div>
          <span className="font-mono">
            {new Intl.NumberFormat('en-GH', { style: 'currency', currency: row.currency }).format(
              (row.direction === 'in' ? 1 : -1) * row.amount_minor / 100,
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function CashMovementDialog({ session, scope, actorId, mayRecord, mayRecover, onClose }) {
  const fields = useId();
  const queryClient = useQueryClient();
  const submitting = useRef(false);
  const [draft, setDraft] = useState({ kind: '', direction: '', amount: '', reference: '', notes: '' });
  const [cursors, setCursors] = useState([null]);
  const [requestId, setRequestId] = useState(null);
  const cursor = cursors.at(-1);
  const sessionKey = hashQueryValue(session.id);
  const ledgerKey = keyWith('billing', 'session-movement-ledger', scope, sessionKey);
  const ledger = useQuery({
    queryKey: [...ledgerKey, hashQueryValue(cursor)],
    queryFn: ({ signal }) => cashMovementApi.list(session.id, { cursor, signal }),
    gcTime: 0, retry: false,
  });
  const pending = useQuery({
    queryKey: keyWith('billing', 'session-movement-recovery', scope, sessionKey),
    queryFn: () => cashMovementRecoveryCandidate(session.id),
    enabled: mayRecover, gcTime: 0, retry: false,
  });
  const receipt = useQuery({
    queryKey: keyWith('billing', 'session-movement-receipt', scope, sessionKey, hashQueryValue(requestId)),
    queryFn: ({ signal }) => cashMovementApi.ownReceipt(session.id, actorId, requestId, { signal }),
    enabled: Boolean(requestId), gcTime: 0, retry: false, refetchOnWindowFocus: false,
  });

  async function refreshSavedMovement() {
    setCursors([null]);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ledgerKey }),
      queryClient.invalidateQueries({ queryKey: billingKeys.cashSessions() }),
      pending.refetch(),
    ]);
  }

  const record = useMutation({
    mutationFn: (input) => cashMovementApi.record(session.id, actorId, input),
    onSuccess: async () => {
      setDraft({ kind: '', direction: '', amount: '', reference: '', notes: '' });
      await refreshSavedMovement();
    },
    onError: () => { void pending.refetch(); },
    gcTime: 0, retry: false,
  });
  const acknowledge = useMutation({
    mutationFn: (id) => acknowledgeWriteReview(id, currentNetworkPrincipal()),
    onSuccess: async () => {
      record.reset();
      await refreshSavedMovement();
    },
    gcTime: 0, retry: false,
  });

  const change = (key, value) => setDraft((current) => ({ ...current, [key]: value }));
  const direction = draft.kind === 'adjustment' ? draft.direction : draft.kind === 'float_in' ? 'in' : 'out';
  const amount = amountInMinorUnits(draft.amount);
  const sized = new TextEncoder().encode(draft.reference.trim()).length <= 100
    && new TextEncoder().encode(draft.notes.trim()).length <= 1000;
  const unknown = Boolean(pending.data || isUnknown(record.error));
  const original = pending.data?.requestId || record.variables?.client_request_id;
  const busy = record.isPending || receipt.isFetching || acknowledge.isPending;
  const valid = draft.kind && direction && amount > 0 && sized && /^[A-Z]{3}$/.test(session.currency);

  function save(event) {
    event.preventDefault();
    if (submitting.current || busy || !mayRecord || unknown || !valid
        || !pending.isSuccess || !ledger.isSuccess || currentNetworkPrincipal()?.id !== actorId) return;
    submitting.current = true;
    record.mutate({
      client_request_id: crypto.randomUUID(),
      movement_type: draft.kind, direction, amount_minor: amount, currency: session.currency,
      reference: draft.reference.trim() || null, notes: draft.notes.trim() || null,
    }, { onSettled: () => { submitting.current = false; } });
  }

  function checkOriginal() {
    if (original === requestId) void receipt.refetch();
    else setRequestId(original);
  }

  function retryOriginal() {
    if (submitting.current || busy || !mayRecord || !record.variables
        || receipt.error?.status !== 404 || currentNetworkPrincipal()?.id !== actorId) return;
    submitting.current = true;
    record.mutate(record.variables, { onSettled: () => { submitting.current = false; } });
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy && !submitting.current) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Cash movements</DialogTitle>
          <DialogDescription>
            {session.drawer_code || 'Cash drawer'} · {new Date(session.opened_at).toLocaleString('en-GH')}
            <span className="block mt-1">This list shows drawer movements. See Payment History for cash payments.</span>
          </DialogDescription>
        </DialogHeader>
        {mayRecord && ledger.isSuccess && pending.isSuccess && !unknown ? (
          <form id={fields} className="space-y-3" onSubmit={save}>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor={`${fields}-kind`}>Movement type</Label>
                <Select value={draft.kind} disabled={busy} onValueChange={(value) => change('kind', value)}>
                  <SelectTrigger className="w-full" id={`${fields}-kind`}><SelectValue placeholder="Choose type" /></SelectTrigger>
                  <SelectContent>{Object.entries(TYPES).map(([value, text]) => <SelectItem key={value} value={value}>{text}</SelectItem>)}</SelectContent>
                </Select>
              </div>
              {draft.kind === 'adjustment' ? (
                <div className="space-y-1">
                  <Label htmlFor={`${fields}-direction`}>Direction</Label>
                  <Select value={draft.direction} disabled={busy} onValueChange={(value) => change('direction', value)}>
                    <SelectTrigger className="w-full" id={`${fields}-direction`}><SelectValue placeholder="Choose direction" /></SelectTrigger>
                    <SelectContent><SelectItem value="in">In</SelectItem><SelectItem value="out">Out</SelectItem></SelectContent>
                  </Select>
                </div>
              ) : null}
              <div className="space-y-1">
                <Label htmlFor={`${fields}-amount`}>Amount ({session.currency})</Label>
                <Input id={`${fields}-amount`} inputMode="decimal" maxLength={11} value={draft.amount} disabled={busy} onChange={(e) => change('amount', e.target.value)} />
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${fields}-reference`}>Reference (optional)</Label>
              <Input id={`${fields}-reference`} maxLength={100} value={draft.reference} disabled={busy} onChange={(e) => change('reference', e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${fields}-notes`}>Notes (optional)</Label>
              <Textarea id={`${fields}-notes`} rows={2} maxLength={1000} value={draft.notes} disabled={busy} onChange={(e) => change('notes', e.target.value)} />
            </div>
            {!sized ? <p role="alert" className="text-sm text-destructive">Shorten the optional details.</p> : null}
          </form>
        ) : null}
        {ledger.isPending ? <p role="status">Loading cash movements…</p> : null}
        {ledger.isSuccess ? <MovementLedger rows={ledger.data.data} /> : null}
        {ledger.isSuccess && (cursors.length > 1 || ledger.data.page?.next_cursor) ? (
          <div className="flex justify-between">
            <Button type="button" variant="outline" size="sm" disabled={cursors.length < 2 || busy} onClick={() => setCursors(cursors.slice(0, -1))}>Previous</Button>
            <Button type="button" variant="outline" size="sm" disabled={!ledger.data.page?.next_cursor || busy} onClick={() => setCursors([...cursors, ledger.data.page.next_cursor])}>Next</Button>
          </div>
        ) : null}
        {[ledger.error, pending.error, record.error, receipt.error, acknowledge.error].filter(Boolean).map((error) => (
          <p key={error.message} className="text-sm text-destructive" role="alert">{error.message}</p>
        ))}
        {record.isSuccess ? <p role="status">Movement recorded.</p> : null}
        {unknown && original && !receipt.isSuccess ? <Button type="button" variant="outline" disabled={busy} onClick={checkOriginal}>Check original movement</Button> : null}
        {unknown && mayRecord && record.variables && receipt.error?.status === 404 ? (
          <Button type="button" variant="outline" disabled={busy} onClick={retryOriginal}>Retry original movement</Button>
        ) : null}
        {pending.data && receipt.isSuccess ? (
          <>
            <MovementLedger rows={[receipt.data.result]} />
            <Button type="button" variant="outline" disabled={busy} onClick={() => acknowledge.mutate(pending.data.reviewId)}>Acknowledge saved movement</Button>
          </>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Close</Button>
          {mayRecord && ledger.isSuccess && pending.isSuccess && !unknown ? (
            <Button type="submit" form={fields} disabled={busy || !valid}>{record.isPending ? 'Recording…' : 'Record movement'}</Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
