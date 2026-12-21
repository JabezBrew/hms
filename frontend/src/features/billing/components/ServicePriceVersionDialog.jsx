import { useId, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { credentialWindowExpired, needsCredentialConfirmation } from '@/features/auth/protectedAction';
import { currentNetworkPrincipal } from '@/lib/api/v2/networkAccessGuard';
import { acknowledgeWriteReview, servicePriceVersionRecoveryCandidate } from '@/lib/api/v2/writeUncertainty';
import { billingKeys } from '@/hooks/useBillingQueries';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { publishFactorRequirement } from '@/shared/lib/factorRequiredSignal';
import { serverClock } from '@/shared/lib/serverClock';
import { keyWith } from '@/shared/lib/queryKeys';
import { priceVersionRequest, priceVersionsApi } from '../api/priceVersions';

const money = new Intl.NumberFormat('en-GH', { style: 'currency', currency: 'GHS' });
const formatRate = (minor) => money.format(minor / 100);

function parseServiceRate(value) {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(value.trim());
  return match ? Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0')) : null;
}

function PriceHistory({ serviceId, scope }) {
  const [cursors, setCursors] = useState([undefined]);
  const cursor = cursors.at(-1);
  const read = useQuery({
    queryKey: keyWith('billing', 'price-version-history', scope, hashQueryValue(serviceId), hashQueryValue(cursor)),
    queryFn: ({ signal }) => priceVersionsApi.history(serviceId, cursor, signal),
    retry: false,
  });
  if (read.isPending) return <p role="status" className="text-sm">Loading price history…</p>;
  if (read.isError) return <p role="alert" className="text-sm">Price history could not be loaded.</p>;
  const rows = read.data.data;
  const next = read.data.page?.has_next ? read.data.page.next_cursor : null;
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-medium">Scheduled prices</h3>
      {rows.length ? (
        <Table stickyColumn={1} aria-label="Scheduled price history" size="sm" selectionMode="none">
          <TableHeader><TableColumn isRowHeader>Rate</TableColumn><TableColumn>Starts (UTC)</TableColumn><TableColumn>Ends before (UTC)</TableColumn></TableHeader>
          <TableBody>
            {rows.map((row) => <TableRow key={row.id} id={row.id}><TableCell>{formatRate(row.amount_minor)}</TableCell><TableCell>{row.effective_from}</TableCell><TableCell>{row.effective_until}</TableCell></TableRow>)}
          </TableBody>
        </Table>
      ) : <p className="text-sm text-muted-foreground">No scheduled prices on this page.</p>}
      {next || cursors.length > 1 ? <nav aria-label="Price history pages" className="flex gap-2">
        <Button type="button" variant="outline" size="sm" disabled={cursors.length === 1 || read.isFetching} onClick={() => setCursors((current) => current.slice(0, -1))}>Previous</Button>
        <Button type="button" variant="outline" size="sm" disabled={!next || cursors.includes(next) || read.isFetching} onClick={() => setCursors((current) => [...current, next])}>Next</Button>
      </nav> : null}
    </section>
  );
}

function PricePeriodForm({ baseline, onReview }) {
  const id = useId();
  const [fields, setFields] = useState({ amount: '', from: '', until: '', reason: '' });
  const [error, setError] = useState(null);
  const change = (field) => (event) => setFields((current) => ({ ...current, [field]: event.target.value }));
  function review(event) {
    event.preventDefault();
    const amount = parseServiceRate(fields.amount);
    if (amount === null) return setError('Enter a non-negative rate with up to nine digits and two decimal places.');
    if (!fields.from || !fields.until || fields.from < baseline.utc_day || fields.until <= fields.from) {
      return setError('Start today or later and choose an end date after the start date.');
    }
    if (!fields.reason.trim()) return setError('Enter a reason for this price change.');
    if (new TextEncoder().encode(fields.reason.trim()).length > 500) return setError('Shorten the reason for this price change.');
    onReview(priceVersionRequest(crypto.randomUUID(), {
      baseline_price_id: baseline.id, amount_minor: amount, effective_from: fields.from, effective_until: fields.until,
    }, fields.reason.trim()));
  }
  return (
    <form className="space-y-3" onSubmit={review}>
      <div className="grid gap-2"><Label htmlFor={`${id}-amount`}>Rate (GHS)</Label><Input id={`${id}-amount`} inputMode="decimal" required value={fields.amount} onChange={change('amount')} /></div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-3">
        <div className="grid gap-2"><Label htmlFor={`${id}-start`}>Effective from (UTC)</Label><Input id={`${id}-start`} type="date" min={baseline.utc_day} required value={fields.from} onChange={change('from')} /></div>
        <div className="grid gap-2"><Label htmlFor={`${id}-end`}>Effective until, exclusive (UTC)</Label><Input id={`${id}-end`} type="date" min={fields.from || baseline.utc_day} required value={fields.until} onChange={change('until')} /></div>
      </div>
      <div className="grid gap-2"><Label htmlFor={`${id}-reason`}>Reason</Label><Input id={`${id}-reason`} maxLength={500} required value={fields.reason} onChange={change('reason')} /></div>
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <Button type="submit">Review price period</Button>
    </form>
  );
}

function PeriodEvidence({ version }) {
  return <div className="space-y-1 text-sm">
    <p>Rate {formatRate(version.amount_minor)}</p>
    <p>From {version.effective_from} through the day before {version.effective_until} (UTC)</p>
  </div>;
}

export function ServicePriceVersionDialog({ serviceId, scope, onClose }) {
  const key = hashQueryValue(serviceId);
  const network = useReadOnlyMode({ optional: true });
  const [expired, setExpired] = useState(false);
  const credentialExpired = () => credentialWindowExpired(serverClock(network?.networkDecision));
  const queryClient = useQueryClient();
  const [reviewed, setReviewed] = useState(null);
  const [receiptId, setReceiptId] = useState(null);
  const saving = useRef(false);
  const base = useQuery({ queryKey: keyWith('billing', 'price-baseline', scope, key), queryFn: ({ signal }) => priceVersionsApi.baseline(serviceId, signal), retry: false });
  const pending = useQuery({ queryKey: keyWith('billing', 'price-recovery', scope, key), queryFn: () => servicePriceVersionRecoveryCandidate(serviceId), gcTime: 0, retry: false });
  const receipt = useQuery({ queryKey: keyWith('billing', 'price-receipt', scope, key, hashQueryValue(receiptId)), queryFn: ({ signal }) => priceVersionsApi.receipt(serviceId, receiptId, signal), enabled: Boolean(receiptId), gcTime: 0, retry: false });
  const publish = useMutation({
    mutationFn: (request) => priceVersionsApi.publish(serviceId, request),
    onSuccess: async () => Promise.all([
      queryClient.invalidateQueries({ queryKey: billingKeys.services() }),
      queryClient.invalidateQueries({ queryKey: keyWith('billing', 'price-version-history', scope, key) }),
      pending.refetch(),
    ]),
    onError: () => { void pending.refetch(); },
    gcTime: 0, retry: false,
  });
  const acknowledge = useMutation({ mutationFn: (reviewId) => acknowledgeWriteReview(reviewId, currentNetworkPrincipal()), onSuccess: () => pending.refetch() });
  const unknown = pending.data || (publish.isError && (publish.error.status === 0 || publish.error.status >= 500 || publish.error.data?.error?.code?.endsWith('_unconfirmed')));
  const originalId = pending.data?.requestId || reviewed?.client_request_id;
  const saved = receipt.isSuccess ? receipt.data : publish.data;
  const busy = publish.isPending || receipt.isFetching || acknowledge.isPending;
  const errors = [base.error, pending.error, receipt.error, publish.error, acknowledge.error].filter(Boolean);
  const needsProof = !saved && (expired || credentialExpired() || errors.some(needsCredentialConfirmation));

  function record() {
    if (!reviewed || busy || saving.current || saved || !base.isSuccess || needsProof) return;
    if (credentialExpired()) return setExpired(true);
    saving.current = true;
    publish.mutate(reviewed, { onSettled: () => { saving.current = false; } });
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy && !saving.current) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader><DialogTitle>Service price versions</DialogTitle><DialogDescription>{base.data?.service_name || 'Review the rate and effective period.'}</DialogDescription></DialogHeader>
        {base.isPending ? <p role="status">Loading baseline price…</p> : null}
        {needsProof ? (
          <p role="alert" className="text-sm">
            Verify your identity before recording or checking a price. Reopen this service after verification
            {unknown ? ' and check the original request.' : ' and review the price again.'} No price will be submitted automatically.
          </p>
        ) : errors.map((error, index) => <p key={index} role="alert" className="text-sm text-destructive">{error.message}</p>)}
        {base.isSuccess ? <p className="text-sm">Baseline {formatRate(base.data.amount_minor)}</p> : null}
        {saved ? <section role="status"><h3 className="font-medium">Price version saved</h3><PeriodEvidence version={saved.version} /></section> : null}
        {!needsProof && base.isSuccess && pending.isSuccess && !reviewed && !unknown && !saved ? <PricePeriodForm baseline={base.data} onReview={setReviewed} /> : null}
        {reviewed && !saved ? <section><h3 className="font-medium">Confirm price period</h3><PeriodEvidence version={reviewed} /><p className="break-words text-sm">{reviewed.reason}</p></section> : null}
        {base.isSuccess && !reviewed && !unknown && !saved ? <PriceHistory serviceId={serviceId} scope={scope} /> : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Close</Button>
          {needsProof ? <Button type="button" disabled={busy} onClick={() => {
            onClose();
            publishFactorRequirement(scope);
          }}>Continue to identity verification</Button> : null}
          {!needsProof && reviewed && !saved && !unknown ? <Button type="button" variant="outline" disabled={busy} onClick={() => { setReviewed(null); publish.reset(); }}>Change period</Button> : null}
          {!needsProof && reviewed && !saved ? <Button type="button" disabled={busy || !base.isSuccess} onClick={record}>{unknown ? 'Retry original price version' : 'Record price version'}</Button> : null}
          {!needsProof && unknown && originalId && !receipt.isSuccess ? <Button type="button" variant="outline" disabled={busy} onClick={() => {
            if (credentialExpired()) return setExpired(true);
            if (receiptId === originalId) void receipt.refetch(); else setReceiptId(originalId);
          }}>Check original price version</Button> : null}
          {pending.data && receipt.isSuccess ? <Button type="button" disabled={busy} onClick={() => acknowledge.mutate(pending.data.reviewId)}>Acknowledge saved price version</Button> : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
