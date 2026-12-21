import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';

export function CloseCashSessionDialog({ drawerCode, expected, isClosing, onCancel, onCloseSession }) {
  const inputId = useId();
  const [count, setCount] = useState('');
  const amount = Number(count);
  const valid = /^\d+(?:\.\d{1,2})?$/.test(count) && Number.isSafeInteger(Math.round(amount * 100));

  function submit(event) {
    event.preventDefault();
    if (valid && !isClosing) onCloseSession(amount);
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !isClosing) onCancel(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Close Cash Session</DialogTitle>
          <DialogDescription>{drawerCode && <span className="block break-words font-mono text-foreground">{drawerCode}</span>}Enter the counted cash. Enter 0 if the drawer is empty.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor={inputId}>Counted cash (GHS)</Label>
            <Input
              id={inputId}
              type="number"
              step="0.01"
              min="0"
              required
              disabled={isClosing}
              value={count}
              onChange={(event) => setCount(event.target.value)}
              className="font-mono"
            />
            {count && !valid && <p role="alert" className="text-sm text-destructive">Enter a nonnegative amount with at most two decimal places.</p>}
            <p className="text-xs text-muted-foreground">Expected so far: {expected}</p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={isClosing} onClick={onCancel}>Cancel</Button>
            <Button type="submit" disabled={!valid || isClosing}>{isClosing ? 'Closing…' : 'Close session'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
