import { useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { getV2ClientScopeKey } from '@/lib/api/v2/client';
import { usePrnOrders, useRequestPrnDose } from '../hooks/usePrnOrders';

const REASONS = {
  admission_inactive: 'This admission is no longer active.',
  unconfigured: 'Ask the prescriber to replace this order with explicit PRN limits.',
  stock_changed: 'The stock item or unit has changed. Prescriber review is required.',
  prescription_on_hold: 'This prescription is on hold.',
  pending_dose: 'Review the outstanding linked-course dose in the MAR before requesting another.',
  not_started: 'The prescribed start time has not been reached.',
  course_ended: 'The prescribed duration has ended.',
  dose_limit: 'The minimum interval or rolling 24-hour limit has not yet cleared.',
};

function PrnRequestDialog({ order, admissionId, canRequest, returnFocusTo, onClose }) {
  const [indication, setIndication] = useState('');
  const [uncertain, setUncertain] = useState(false);
  const [requestId] = useState(() => crypto.randomUUID());
  const busy = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const mutation = useRequestPrnDose();
  const locked = mutation.isPending || uncertain || !canRequest;
  const close = () => { if (!busy.current) onClose(); };
  const submit = async () => {
    if (busy.current || locked || !indication.trim()) return;
    busy.current = true;
    const scope = getV2ClientScopeKey();
    const isCurrent = () => mounted.current && getV2ClientScopeKey() === scope;
    try {
      await mutation.mutateAsync({ prescription_id: order.prescription_id, admission_case_id: admissionId, client_request_id: requestId, indication });
      if (!isCurrent()) return;
      toast.success('Dose requested. Pharmacy must record supply before it can be administered.');
      onClose();
    } catch (error) {
      if (!isCurrent()) return;
      if (error?.name === 'PrnRequestUnconfirmedError') setUncertain(true);
      toast.error(error?.message || 'The dose request could not be saved.');
    } finally { busy.current = false; }
  };
  return <Dialog open onOpenChange={(open) => { if (!open) close(); }}><DialogContent
    className="z-[300] max-h-[90dvh] overflow-y-auto"
    overlayClassName="z-[290]"
    onCloseAutoFocus={(event) => {
      if (!returnFocusTo.isConnected || returnFocusTo.disabled) return;
      event.preventDefault();
      returnFocusTo.focus();
    }}
  >
    <DialogHeader><DialogTitle>Request one as-needed dose</DialogTitle><DialogDescription>{order.medication_name} · {order.dose} · {order.route}</DialogDescription></DialogHeader>
    <p className="text-sm text-muted-foreground">Prescribed indication: {order.prn_policy?.indication}</p>
    <div className="space-y-2"><Label htmlFor="prn-dose-indication">Why is this dose needed now?</Label><Textarea id="prn-dose-indication" value={indication} onChange={(event) => setIndication(event.target.value)} maxLength={500} disabled={locked} /></div>
    {uncertain && <Alert variant="destructive"><AlertDescription>The request may have been saved. Close this dialog and review the refreshed MAR and outstanding dose. Do not make another request to replace it.</AlertDescription></Alert>}
    <DialogFooter><Button variant="outline" onClick={close} disabled={mutation.isPending}>{uncertain ? 'Close' : 'Cancel'}</Button><Button onClick={submit} disabled={locked || !indication.trim()}>{mutation.isPending ? 'Requesting…' : 'Request dose'}</Button></DialogFooter>
  </DialogContent></Dialog>;
}

export function PrnOrders({ admissionId, patientId }) {
  return <PrnOrdersWorkspace key={`${admissionId}:${patientId ?? ''}`} admissionId={admissionId} patientId={patientId} />;
}
function PrnOrdersWorkspace({ admissionId, patientId }) {
  const query = usePrnOrders(admissionId, patientId);
  const orders = query.data?.pages.flatMap((page) => page.items) || [];
  const hasDuplicate = new Set(orders.map(({ prescription_id }) => prescription_id)).size !== orders.length;
  return <Card className="min-w-0 gap-2 py-3 [overflow-wrap:anywhere]">
    <CardHeader className="px-4">
      <CardTitle className="text-base">As-needed medications</CardTitle>
      {!query.isError && !hasDuplicate && orders.length > 0 && (
        <CardDescription>Request one indicated dose, arrange pharmacy supply, then record what happened in the MAR. Earlier recorded and pending doses in linked courses count toward the reviewed limits, including when medication changes.</CardDescription>
      )}
    </CardHeader>
    <CardContent className="space-y-4 px-4">
      {query.isError || hasDuplicate
        ? <Alert variant="destructive"><AlertDescription>As-needed orders could not be fully refreshed. <Button variant="link" disabled={query.isFetching} onClick={() => query.refetch()}>Reload orders</Button></AlertDescription></Alert>
        : query.isPending || !query.isFetchedAfterMount
          ? <p role="status" className="text-sm text-muted-foreground">Loading as-needed orders…</p>
          : <PrnOrderList admissionId={admissionId} orders={orders} query={query} />}
    </CardContent>
  </Card>;
}

function PrnOrderList({ admissionId, orders, query }) {
  const [selected, setSelected] = useState(null);
  const currentOrder = selected && orders.find(({ prescription_id }) => prescription_id === selected.order.prescription_id);
  const canRequest = (order) => !query.isFetching && Boolean(order?.prn_policy) && !order.unavailable_reason;
  return <>
      {selected && <PrnRequestDialog order={currentOrder || selected.order} admissionId={admissionId} canRequest={canRequest(currentOrder)} returnFocusTo={selected.trigger} onClose={() => setSelected(null)} />}
      {orders.length === 0 && <p className="text-sm text-muted-foreground">No active as-needed orders for this patient.</p>}
      {orders.map((order) => <div key={order.prescription_id} className="flex flex-col gap-3 border-b border-border pb-4 last:border-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1"><p className="text-sm font-medium">{order.medication_name}</p><p className="text-sm text-muted-foreground">{order.dose} · {order.route}</p>
          {order.prn_policy && <><p className="text-sm">{order.prn_policy.indication}</p><p className="text-xs text-muted-foreground">At least {order.prn_policy.minimum_interval_hours} hours apart · maximum {order.prn_policy.maximum_doses_per_24_hours} {order.prn_policy.maximum_doses_per_24_hours === 1 ? 'dose' : 'doses'} in 24 hours · {order.prn_policy.stock_units_per_dose} {order.prn_policy.stock_unit} per dose</p><p className="text-xs text-muted-foreground">Linked-course doses in past 24 hours: {order.administered_in_last_24_hours}</p></>}
          {order.unavailable_reason && <p className="text-xs text-muted-foreground">{REASONS[order.unavailable_reason] || 'Review this order before requesting a dose.'}</p>}
          {order.pending_medication_administration_id && <p className="text-xs font-medium">{order.pending_is_dispensed ? 'Outstanding linked-course dose supplied — record its outcome in the MAR.' : 'Outstanding linked-course dose awaiting pharmacy supply.'}</p>}
          {order.next_eligible_at && <p className="text-xs text-muted-foreground">Next eligibility check: {new Date(order.next_eligible_at).toISOString().slice(0,16).replace('T',' ')} UTC</p>}
        </div><Button size="sm" variant="outline" onClick={(event) => setSelected({ order, trigger: event.currentTarget })} disabled={!canRequest(order)}>Request one dose</Button>
      </div>)}
      {query.hasNextPage && <Button variant="outline" disabled={query.isFetching} onClick={() => query.fetchNextPage()}>{query.isFetchingNextPage ? 'Loading…' : 'Load more as-needed orders'}</Button>}
  </>;
}
