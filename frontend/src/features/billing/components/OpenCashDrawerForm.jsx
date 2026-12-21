import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useCashDrawers, useOpenCashSession } from '@/features/billing/hooks';
import { CashDrawerSelect } from './CashDrawerSelect';

export function OpenCashDrawerForm({ onOpened }) {
  const floatId = useId();
  const drawers = useCashDrawers();
  const openSession = useOpenCashSession();
  const [drawerId, setDrawerId] = useState(null);
  const [openingFloat, setOpeningFloat] = useState('0.00');
  const items = drawers.data?.map(({ id, name, code }) => ({ id, label: `${name} (${code})` })) ?? [];
  const selectedId = items.some(({ id }) => id === drawerId) ? drawerId : null;
  const amount = Number(openingFloat);
  const validAmount = /^\d+(?:\.\d{1,2})?$/.test(openingFloat) && Number.isSafeInteger(Math.round(amount * 100));
  const canOpen = drawers.isSuccess && selectedId && validAmount;

  async function openDrawer() {
    if (!canOpen || openSession.isPending) return;
    try {
      const session = await openSession.mutateAsync({ drawer_id: selectedId, opening_float_amount: amount });
      // The caller still requires this ID in its own refreshed, eligible session list.
      if (session?.id && session.drawer_id === selectedId && session.status === 'open') {
        onOpened?.(session.id);
      }
      toast.success('Cash session opened');
    } catch (error) {
      toast.error(error.message || 'Failed to open cash session');
    }
  }

  if (drawers.isPending) return <p role="status" className="text-sm text-muted-foreground">Loading cash drawers…</p>;
  if (drawers.isError) return (
    <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="text-sm text-destructive">Cash drawers could not be loaded.</p>
      <Button type="button" variant="outline" size="sm" onClick={() => drawers.refetch()}>Retry</Button>
    </div>
  );
  if (!items.length) return <p className="text-sm text-muted-foreground">No active cash drawers.</p>;

  return (
    <div className="grid min-w-0 gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))]">
      <CashDrawerSelect items={items} selectedId={selectedId} onSelect={setDrawerId} disabled={openSession.isPending} />
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-32 flex-1 space-y-2">
          <Label htmlFor={floatId}>Opening float (GHS)</Label>
          <Input id={floatId} type="number" required min="0" step="0.01" aria-invalid={!validAmount} disabled={openSession.isPending} value={openingFloat} onChange={(event) => setOpeningFloat(event.target.value)} />
        </div>
        <Button type="button" disabled={!canOpen || openSession.isPending} onClick={openDrawer}>
          {openSession.isPending ? 'Opening…' : 'Open Session'}
        </Button>
      </div>
      {!validAmount && <p role="alert" className="col-span-full text-sm text-destructive">Enter a starting amount with up to two decimal places. Enter 0 for an empty drawer.</p>}
    </div>
  );
}
