import { InventoryRecordMetadata } from '../../components/InventoryRecordMetadata';
import { useId } from 'react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { displayText } from '../model';
import { CategoryValues } from './CategoryValues';
export function CategoryCurrent({ category, eligibility, access, onAction, disabled }) {
  const lifecycleHint = useId();
  const blocked = eligibility.lifecycle_blocked_by;
  return <section className="@container/record grid min-w-0 gap-4 rounded-xl border bg-card p-4">
    <div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><h2 className="whitespace-pre-wrap font-heading text-xl font-semibold [overflow-wrap:anywhere]">{displayText(category.name)}</h2><p className="mt-1 whitespace-pre-wrap font-mono text-sm text-muted-foreground [overflow-wrap:anywhere]">{category.code} · Revision {category.version}</p></div><Badge variant="secondary">{category.is_active ? 'Active' : 'Retired'}</Badge></div>
    <CategoryValues compact value={category} />
    {eligibility.parent_unavailable && <p className="text-sm text-muted-foreground">The saved parent category is unavailable. You can keep or replace it.</p>}
    {access.canManage && <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={disabled || !access.canWrite} onClick={() => onAction({ action: 'correct', category, eligibility })}>Correct category details</Button><Button type="button" variant="outline" disabled={disabled || !access.canWrite || Boolean(blocked)} aria-describedby={lifecycleHint} onClick={() => onAction({ action: category.is_active ? 'retire' : 'reactivate', category, eligibility })}>{category.is_active ? 'Review category retirement' : 'Review category reactivation'}</Button></div>}
    <p id={lifecycleHint} className="text-sm text-muted-foreground">{blocked ? `${blocked === 'item_reference' ? 'An item' : 'A child category'} still references this category. You can correct its details, but you cannot retire or reactivate it.` : 'Only unused categories can be retired or reactivated.'}</p>
    <InventoryRecordMetadata label="Permanent category identity" record={category} />
  </section>;
}
