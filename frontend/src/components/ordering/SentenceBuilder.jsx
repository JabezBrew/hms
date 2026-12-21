import Plus from 'lucide-react/dist/esm/icons/plus.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

const INITIAL_ORDER = { drug: '', dose: '', route: 'PO', frequency: 'Daily', duration: '30 days' };

export function SentenceBuilder() {
  const [orders, setOrders] = useState([]);
  const [currentOrder, setCurrentOrder] = useState(INITIAL_ORDER);
  const canAdd = currentOrder.drug.trim() && currentOrder.dose.trim();

  function addOrder() {
    if (!canAdd) return;
    setOrders([...orders, { ...currentOrder, id: Date.now() }]);
    setCurrentOrder(INITIAL_ORDER);
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Medication drafts cannot be signed or sent here.</p>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] items-end gap-3">
        <div className="space-y-2">
          <Label htmlFor="draft-drug">Medication</Label>
          <Input
            id="draft-drug"
            autoComplete="off"
            value={currentOrder.drug}
            onChange={(e) => setCurrentOrder({ ...currentOrder, drug: e.target.value })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="draft-dose">Dose</Label>
          <Input
            id="draft-dose"
            autoComplete="off"
            value={currentOrder.dose}
            onChange={(e) => setCurrentOrder({ ...currentOrder, dose: e.target.value })}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="draft-route">Route</Label>
          <Select value={currentOrder.route} onValueChange={(route) => setCurrentOrder({ ...currentOrder, route })}>
            <SelectTrigger id="draft-route" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="PO">PO</SelectItem>
              <SelectItem value="IV">IV</SelectItem>
              <SelectItem value="IM">IM</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="draft-frequency">Frequency</Label>
          <Select value={currentOrder.frequency} onValueChange={(frequency) => setCurrentOrder({ ...currentOrder, frequency })}>
            <SelectTrigger id="draft-frequency" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="Daily">Daily</SelectItem>
              <SelectItem value="BID">Twice Daily</SelectItem>
              <SelectItem value="TID">Three Times Daily</SelectItem>
              <SelectItem value="Q4H">Every 4 Hours</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="draft-duration">Duration</Label>
          <Input
            id="draft-duration"
            autoComplete="off"
            value={currentOrder.duration}
            onChange={(e) => setCurrentOrder({ ...currentOrder, duration: e.target.value })}
          />
        </div>
        <Button onClick={addOrder} disabled={!canAdd}>
          <Plus className="size-4" /> Add to draft
        </Button>
      </div>
      {orders.length > 0 && (
        <ul className="divide-y rounded-lg border bg-card">
          {orders.map((order) => (
            <li key={order.id} className="flex items-center justify-between gap-2 px-3 py-2">
              <div className="flex min-w-0 flex-wrap gap-x-2 text-sm [overflow-wrap:anywhere]">
                <span className="font-semibold">{order.drug} {order.dose}</span>
                <span className="text-muted-foreground">{order.route} {order.frequency} {order.duration && `for ${order.duration}`}</span>
              </div>
              <Button variant="ghost" size="icon" aria-label={`Remove ${order.drug} ${order.dose}`} onClick={() => setOrders(orders.filter((o) => o.id !== order.id))} className="shrink-0 text-destructive">
                <X className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
