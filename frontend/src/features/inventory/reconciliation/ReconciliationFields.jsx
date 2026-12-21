import { copySensitiveText } from '@/lib/sensitiveClipboard';
import { Link } from 'react-router-dom';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useStaff } from '@/features/staff/hooks';
import { validReconciliationId } from './model';

export function ReconciliationBasis({ basis }) {
  return (
    <dl className="grid grid-cols-2 gap-3 rounded-lg border p-3 text-sm">
      <div><dt className="text-muted-foreground">Item</dt><dd>{basis.item_name}</dd></div>
      <div><dt className="text-muted-foreground">Storage location</dt><dd>{basis.location_name}</dd></div>
      <div><dt className="text-muted-foreground">Register balance</dt><dd>{basis.register_balance} {basis.unit}</dd></div>
      <div><dt className="text-muted-foreground">Recorded stock</dt><dd>{basis.recorded_stock} {basis.unit}</dd></div>
    </dl>
  );
}

function CountField({ label, value, onChange }) {
  return <div className="grid gap-2">
    <Label htmlFor="reconciliation-count">{label}</Label>
    <Input id="reconciliation-count" type="number" min={0} step={1} required value={value}
      onChange={(event) => onChange(event.target.value)} />
  </div>;
}

export function PrepareReconciliationForm({ basis, actorId, busy, onPrepare }) {
  const { data, isPending, isError } = useStaff({ page_size: 100 });
  const staff = Array.isArray(data) ? data : data?.results || [];
  const witnesses = isError ? [] : staff.filter((person) => validReconciliationId(person.user_id)
    && person.user_id !== actorId && person.is_active !== false);
  if (basis.recorded_stock === basis.register_balance) {
    return <p>The register and recorded stock agree.</p>;
  }

  return (
    <form className="grid gap-4" onSubmit={(event) => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const rawCount = fields.get('count');
      const count = Number(rawCount);
      const witness = fields.get('witness');
      if (typeof rawCount === 'string' && rawCount !== '' && count === basis.recorded_stock
        && witnesses.some((person) => person.user_id === witness)) {
        onPrepare(count, witness);
      }
    }}>
      <ReconciliationBasis basis={basis} />
      <p className="text-sm text-muted-foreground">The physical count must agree with recorded stock to correct the register.</p>
      <div className="grid gap-2">
        <Label htmlFor="reconciliation-preparer-count">Physical count</Label>
        <Input id="reconciliation-preparer-count" name="count" type="number" min={basis.recorded_stock}
          max={basis.recorded_stock} step={1} required disabled={busy} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="reconciliation-witness">Witness</Label>
        <Select name="witness" required disabled={busy || isPending || !witnesses.length}>
          <SelectTrigger id="reconciliation-witness"><SelectValue placeholder="Select witness" /></SelectTrigger>
          <SelectContent>
            {witnesses.map((person) => <SelectItem key={person.user_id} value={person.user_id}>
              {person.display_name || person.name || person.user_id}
            </SelectItem>)}
          </SelectContent>
        </Select>
        {isError && <p role="alert" className="text-sm">The witness directory could not be loaded.</p>}
        {!isPending && !isError && !witnesses.length && <p className="text-sm">No witnesses are available.</p>}
      </div>
      <Button className="justify-self-end" type="submit" disabled={busy || !witnesses.length}>
        {busy ? 'Preparing…' : 'Prepare witness review'}
      </Button>
    </form>
  );
}

export function SavedReconciliation({ review, actorId, count, onCountChange, onApprove, busy }) {
  const id = review.input.client_request_id;
  const path = `/inventory/controlled/${review.input.basis.latest_entry_id}?action=reconciliation&review=${id}`;
  const [copyStatus, setCopyStatus] = useState('');
  const copyLink = async () => {
    try {
      if (!await copySensitiveText(new URL(path, window.location.origin).href)) return;
      setCopyStatus('Review link copied');
    } catch {
      setCopyStatus('Copy the link from Open exact review.');
    }
  };
  return (
    <div className="grid gap-4">
      <ReconciliationBasis basis={review.input.basis} />
      <p>Prepared physical count: {review.input.counted_quantity} {review.input.basis.unit}</p>
      {review.receipt ? (
        <p role="status">Reconciliation recorded. Register balance: {review.receipt.balance_after} {review.input.basis.unit}.</p>
      ) : <p className="text-sm text-muted-foreground">
        Witness review expires {new Date(review.expires_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.
      </p>}
      <div className="flex flex-wrap items-center gap-3">
        <Link className="text-sm underline" to={path}>Open exact review</Link>
        {!review.receipt && <Button type="button" variant="outline" size="sm" onClick={copyLink}>Copy review link</Button>}
      </div>
      {copyStatus && <p role="status" className="text-sm">{copyStatus}</p>}
      {!review.receipt && review.input.witness_user_id === actorId && (
        <form className="grid gap-3" onSubmit={(event) => {
          event.preventDefault();
          if (count !== '' && Number(count) === review.input.counted_quantity) onApprove(Number(count));
        }}>
          <CountField label="Your physical count" value={count} onChange={onCountChange} />
          <p className="text-sm text-muted-foreground">Confirm your password after the review starts to approve this count.</p>
          <Button type="submit" className="justify-self-end"
            disabled={busy || count === '' || Number(count) !== review.input.counted_quantity}>
            {busy ? 'Recording…' : 'Approve reconciliation'}
          </Button>
        </form>
      )}
    </div>
  );
}
