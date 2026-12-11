import { Button } from '@/components/ui/button';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { CatalogValues, RawValue } from './CatalogDetail';
import { orderingCopy } from '../model';
export function CatalogReceipt({ receipt }) {
  return <div className="grid min-w-0 gap-3 [overflow-wrap:anywhere]"><CatalogValues subject={receipt.subject} /><p>Original requested availability: <strong>{receipt.reviewed_input.is_active ? 'Active' : 'Inactive'}</strong></p><p>{receipt.changed ? 'Availability changed in this original command.' : 'This request was recorded without changing the definition, revision or attribution.'}</p><div><p className="text-xs text-muted-foreground">Recorded reason (escaped exact text)</p><pre className="whitespace-pre-wrap break-all rounded border bg-muted/20 p-3 text-sm">{JSON.stringify(receipt.reviewed_input.reason)}</pre></div><p>Ordering observation at that command: {orderingCopy(receipt.subject.ordering)}</p><p className="text-xs">Recorded: <RawValue value={receipt.recorded_at} /></p><p className="text-xs text-muted-foreground">This immutable original can predate current definition or member availability. Current details and general history cannot establish a missing command outcome.</p></div>;
}
export function CatalogResult({ controller, access, onDone, finishing }) {
  const { saved } = controller;
  const receipt = access.readReady && saved?.lease.isCurrent() ? saved.receipt : null;
  return <div className="grid min-w-0 gap-4">
    <Alert>
      <AlertTitle>{receipt ? 'Original availability result confirmed' : saved ? 'Check the original availability result' : 'Availability change needs reconciliation'}</AlertTitle>
      {receipt && <AlertDescription><CatalogReceipt receipt={receipt} /></AlertDescription>}
      {!saved && <AlertDescription>The reply was lost or could not be validated. Its original request stays fixed; a missing receipt does not authorize a new change.</AlertDescription>}
    </Alert>
    {controller.error && <p role="alert">{controller.error}</p>}
    {receipt && controller.refreshFailed && <p role="alert">The original result remains confirmed. Refresh current definitions before another change.</p>}
    {receipt ? <Button type="button" disabled={controller.busy || finishing} onClick={onDone}>Refresh definitions and finish review</Button> : <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" disabled={!access.canRecover || controller.busy} onClick={() => controller.run(null, true)}>Check original availability result</Button>
      {!saved && <Button type="button" variant="outline" disabled={!access.canWrite || controller.busy} onClick={() => controller.run()}>Retry exact reviewed change</Button>}
    </div>}
  </div>;
}
