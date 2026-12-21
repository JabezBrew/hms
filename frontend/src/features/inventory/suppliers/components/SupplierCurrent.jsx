import { InventoryRecordMetadata } from '../../components/InventoryRecordMetadata';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { displayText } from '../model';
import { SupplierValues } from './SupplierValues';
export function SupplierCurrent({ supplier, eligibility, access, onAction, disabled }) {
  const lifecycleHint = useId();
  const blocked = eligibility.lifecycle_blocked_by;
  return <section className="@container/record grid min-w-0 gap-4 rounded-xl border bg-card p-4">
    <div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><h2 className="whitespace-pre-wrap font-heading text-xl font-semibold [overflow-wrap:anywhere]">{displayText(supplier.name)}</h2><p className="mt-1 whitespace-pre-wrap font-mono text-sm text-muted-foreground [overflow-wrap:anywhere]">{supplier.code} · Revision {supplier.version}</p></div><Badge variant="secondary">{supplier.is_active ? 'Active' : 'Retired'}</Badge></div>
    <SupplierValues compact value={supplier} />

    {access.canManage && <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={disabled || !access.canWrite} onClick={() => onAction({ action: 'correct', supplier, eligibility })}>Correct supplier details</Button><Button type="button" variant="outline" disabled={disabled || !access.canWrite || Boolean(blocked)} aria-describedby={lifecycleHint} onClick={() => onAction({ action: supplier.is_active ? 'retire' : 'reactivate', supplier, eligibility })}>{supplier.is_active ? 'Review supplier retirement' : 'Review supplier reactivation'}</Button></div>}
    <p id={lifecycleHint} className="text-sm text-muted-foreground">{blocked ? 'An item still references this supplier. You can correct its details, but you cannot retire or reactivate it.' : 'Only unused suppliers can be retired or reactivated.'}</p>
    <InventoryRecordMetadata label="Supplier reference" record={supplier} />
  </section>;
}
