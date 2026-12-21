import { physicalStockBasis } from '../prescribing/scheduledStockPolicy';
import { useLayoutEffect, useRef, useState } from 'react';
import { useAuth } from '@/lib/auth';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { getV2ClientScopeKey } from '@/lib/api/v2/client';
import { currentNetworkAuthorityScope } from '@/lib/api/v2/networkAccessGuard';
import { canReadDispensing } from '../api/dispensingSafety';
import { useDispenseMedication } from '@/features/nursing/hooks';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { DispensingLocationPicker } from './DispensingLocationPicker';
import { DispensingPatientDetails } from './DispensingPatientDetails';

const receiptTime = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

export function DispensingIssueReceipt({ saved, location, original = false }) {
  const { dispensed_dose_count: supplied, remaining_dose_count: remaining, issue_receipt: issue } = saved;
  return <div className="space-y-4">
    <Alert role="status"><AlertTitle>{original || issue.replayed ? 'Original supply confirmed' : 'Supply confirmed'}</AlertTitle>
      <AlertDescription>{supplied} {supplied === 1 ? 'dose' : 'doses'} supplied · {remaining} {remaining === 1 ? 'dose' : 'doses'} remaining at the time of issue. The server recorded {saved.issued_stock_quantity} {saved.issued_stock_unit} issued from stock.</AlertDescription>
    </Alert>
    <p className="text-sm text-muted-foreground">{location && `${location.name} · `}<time dateTime={issue.recorded_at}>{receiptTime.format(new Date(issue.recorded_at))} UTC</time></p>
    <Table aria-label="Lots issued" size="sm">
      <TableHeader>
        <TableColumn isRowHeader>Batch</TableColumn>
        <TableColumn>Expiry</TableColumn>
        <TableColumn>Issued ({saved.issued_stock_unit})</TableColumn>
      </TableHeader>
      <TableBody items={issue.lots}>{(lot) => <TableRow id={lot.batch_id}>
        <TableCell>{lot.batch_number}</TableCell>
        <TableCell>{lot.expires_on ? <time dateTime={lot.expires_on}>{lot.expires_on}</time> : 'No expiry recorded'}</TableCell>
        <TableCell>{lot.quantity}</TableCell>
      </TableRow>}</TableBody>
    </Table>
  </div>;
}

export function DispensingConfirmationDialog({ medication, unresolvedReview, queueAvailable = true, onRefreshQueue, onUnconfirmed, onConfirmed, onClose, onBusy }) {
  const { user } = useAuth();
  const network = useReadOnlyMode({ optional: true });
  const canReadQueue = queueAvailable && network?.canRead !== false && canReadDispensing(user);
  const canDispense = canReadQueue && (network?.canWrite() ?? true);
  const [location, setLocation] = useState(unresolvedReview?.location || null);
  const [quantity, setQuantity] = useState(() => {
    const doses = unresolvedReview?.command.quantity ?? medication.dose_count;
    return Number.isSafeInteger(doses) && doses > 0 ? String(doses) : '';
  });
  const [saved, setSaved] = useState(null);
  const [error, setError] = useState(null);
  const [unknown, setUnknown] = useState(unresolvedReview || null);
  const active = useRef(false); const mounted = useRef(true); const mutation = useDispenseMedication();
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const doses = Number(quantity); const validQuantity = Number.isSafeInteger(doses) && doses > 0 && doses <= medication.dose_count;
  const linked = Boolean(medication.inventory_item_id && medication.inventory_item_name && medication.inventory_item_code && medication.inventory_item_unit);
  const stockPolicy = physicalStockBasis(medication);
  const unitsChanged = Boolean(stockPolicy && medication.inventory_item_unit && stockPolicy.stock_unit !== medication.inventory_item_unit);
  const stockQuantity = stockPolicy ? doses * stockPolicy.stock_units_per_dose : null;
  const validStock = Boolean(stockPolicy && Number.isSafeInteger(stockQuantity) && stockQuantity > 0);
  const locked = mutation.isPending || unknown || Boolean(saved);
  const close = () => { if (!active.current) onClose(); };
  const sendReviewedIssue = async (review) => {
    if (active.current || mutation.isPending || !canDispense) return;
    const transport = getV2ClientScopeKey();
    const authority = currentNetworkAuthorityScope();
    const isCurrent = () => mounted.current && getV2ClientScopeKey() === transport && currentNetworkAuthorityScope() === authority;
    active.current = true; onBusy?.(true); setError(null);
    try {
      const response = await mutation.mutateAsync(review.command);
      if (isCurrent()) { setSaved(response.data); setUnknown(null); onConfirmed?.(); }
    } catch (value) {
      if (isCurrent()) {
        setError(value);
        if (value.name === 'PharmacyDispenseUnconfirmedError') { setUnknown(review); onUnconfirmed(review); }
      }
    } finally { active.current = false; onBusy?.(false); }
  };
  const submit = () => {
    if (active.current || locked || !canDispense || !location || !linked || unitsChanged || !validQuantity || !validStock) return;
    const command = {
      fulfillmentId: medication.fulfillment_id || medication.id,
      itemId: medication.inventory_item_id,
      locationId: location.id,
      quantity: doses,
      stockPolicy: { stock_unit: stockPolicy.stock_unit, stock_units_per_dose: stockPolicy.stock_units_per_dose },
      clientRequestId: crypto.randomUUID(),
    };
    void sendReviewedIssue({ command, location });
  };
  return <Dialog open onOpenChange={(next) => { if (!next) close(); }}><DialogContent className="max-h-[92dvh] grid-cols-1 grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-4 [overflow-wrap:anywhere] sm:max-w-xl sm:p-5">
    <DialogHeader className="pr-5 text-left"><DialogTitle>Confirm dispensing</DialogTitle><DialogDescription>{canReadQueue
      ? [medication.patient_name, medication.patient_mrn || medication.patient_code, medication.medication_name, medication.dosage || medication.dose, medication.route, medication.frequency].filter(Boolean).join(' · ')
      : 'Refresh the dispensing queue to continue.'}</DialogDescription></DialogHeader>
    <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain pr-1">{!canReadQueue ? <Alert variant="destructive"><AlertDescription>The dispensing queue could not be refreshed. <Button type="button" variant="link" onClick={onRefreshQueue}>Refresh queue</Button></AlertDescription></Alert>
      : saved ? <DispensingIssueReceipt saved={saved} location={location} /> : <>
      <DispensingPatientDetails medication={medication} mrn={medication.patient_mrn || medication.patient_code} ward={medication.ward_name} />
      <section className="grid gap-1 rounded-xl border bg-muted/30 p-3" aria-label="Linked stock item"><h3 className="text-sm font-medium">Linked stock item</h3>{linked ? <><p className="text-sm">{medication.inventory_item_name}</p><p className="text-xs text-muted-foreground">{medication.inventory_item_code} · {medication.inventory_item_unit}</p></> : <p role="alert" className="text-sm text-destructive">Linked stock details are unavailable. Refresh the queue before supplying this order.</p>}</section>
      {stockPolicy ? <p className="text-sm">Each dose uses {stockPolicy.stock_units_per_dose} {stockPolicy.stock_unit} of linked stock.</p> : <p role="alert" className="text-sm text-destructive">The saved stock basis is unconfigured. Ask the prescriber to review a new linked course before supply.</p>}
      {unitsChanged && <p role="alert" className="text-sm text-destructive">The catalog unit changed after prescribing. Prescriber review is required before supply.</p>}
      {stockPolicy && validQuantity && !validStock && <p role="alert" className="text-sm text-destructive">This quantity exceeds the supported whole-stock range. Choose fewer doses and review the stock quantity.</p>}
      <DispensingLocationPicker value={location} onSelect={setLocation} disabled={locked || !canDispense} />
      <div className="grid gap-2"><Label htmlFor="pharmacy-doses-to-supply">Doses to supply</Label><Input id="pharmacy-doses-to-supply" type="number" min="1" max={medication.dose_count} step="1" value={quantity} disabled={locked || !canDispense} onChange={(event) => setQuantity(event.target.value)} /><p className="text-xs text-muted-foreground">{medication.dose_count} {medication.dose_count === 1 ? 'dose remains' : 'doses remain'} on this request.{stockQuantity !== null && validQuantity && validStock ? ` This supply uses ${stockQuantity} ${stockPolicy.stock_unit}.` : ''}</p></div>
      {error && error.name !== 'PharmacyDispenseUnconfirmedError' && <Alert variant="destructive"><AlertDescription>{error.message}</AlertDescription></Alert>}
      {unknown && <Alert variant="destructive"><AlertTitle>Supply status unknown</AlertTitle><AlertDescription>Supply may have been recorded. Retry this unchanged issue to check the original result.</AlertDescription></Alert>}
    </>}</div>
    <DialogFooter className="flex-wrap border-t pt-3"><Button type="button" variant="outline" disabled={mutation.isPending} onClick={close}>{saved ? 'Done' : 'Cancel'}</Button>{!saved && <Button type="button" disabled={locked || !canDispense || !linked || Boolean(unitsChanged) || !location || !validQuantity || !validStock} onClick={submit}>{mutation.isPending && !unknown ? 'Dispensing…' : 'Confirm Dispense'}</Button>}
      {unknown && <Button type="button" disabled={!canDispense || mutation.isPending} onClick={() => sendReviewedIssue(unknown)}>{mutation.isPending ? 'Checking original issue…' : 'Retry unchanged issue'}</Button>}
    </DialogFooter>
  </DialogContent></Dialog>;
}
