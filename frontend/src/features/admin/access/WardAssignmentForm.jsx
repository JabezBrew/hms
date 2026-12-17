import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { StaffSearch } from './GrantChoices';
import { useAppointmentChoices, useCreateManagedGrant } from './useAuthorityAppointment';
import { practitioners, roles, wardAssignmentApi, wards } from './wardAssignment';

function WardChoice({ user, label, kind, loadChoices, search, onChange }) {
  const id = useId();
  const result = useAppointmentChoices({ user, kind, search, enabled: true, loadChoices });
  const choose = event => onChange(result.rows.find(row => row.id === event.target.value), result.cursor);
  const page = callback => { onChange(null); callback(); };
  return <div className="grid gap-2">
    <Label htmlFor={id}>{label}</Label>
    {result.error ? <Button type="button" variant="outline" onClick={result.retry}>Retry loading {label.toLowerCase()}</Button>
      : <select id={id} required disabled={!result.current} defaultValue="" onChange={choose}
        className="h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm">
        <option value="">{!result.current ? 'Loading…' : result.rows.length ? 'Choose ' + label.toLowerCase() : 'No choices on this page'}</option>
        {result.rows.map(row => <option key={row.id} value={row.id} disabled={row.userId === user.id}>{row.label}</option>)}
      </select>}
    {(result.page > 1 || result.next) && <nav aria-label={label + ' pages'} className="flex gap-2">
      <Button type="button" size="sm" variant="outline" disabled={result.page === 1} onClick={() => page(result.previous)}>Previous</Button>
      <Button type="button" size="sm" variant="outline" disabled={!result.next} onClick={() => page(result.next)}>Next</Button>
    </nav>}
  </div>;
}

function WardEditor({ user, onReview, onClose, enabled }) {
  const [draft, setDraft] = useState({ search: '', primary: false });
  const id = useId();
  const edit = patch => setDraft(previous => ({ ...previous, ...patch }));
  const { staff, ward, role, primary } = draft;
  const ready = enabled && staff && staff.userId !== user.id && ward && role;
  const review = () => {
    if (ready) onReview({ ...draft, body: {
      practitioner_id: staff.id, ward_id: ward.id, role_code: role.id, is_active: true, is_primary: primary,
    } });
  };
  return <>
    <StaffSearch search={draft.search} onSearch={search => edit({ search, staff: null })} />
    <WardChoice user={user} label="Practitioner" kind="practitioners" loadChoices={practitioners}
      key={hashQueryValue(draft.search)} search={draft.search} onChange={(staff, staffCursor) => edit({ staff, staffCursor })} />
    <WardChoice user={user} label="Ward" kind="ward-options" loadChoices={wards} onChange={(ward, wardCursor) => edit({ ward, wardCursor })} />
    <WardChoice user={user} label="Ward role" kind="ward-roles" loadChoices={roles} onChange={role => edit({ role })} />
    <div className="flex items-start gap-2">
      <Checkbox id={id} checked={primary} onCheckedChange={value => edit({ primary: value === true })} />
      <Label htmlFor={id}>Replace any current primary ward with this one</Label>
    </div>
    <DialogFooter>
      <Button variant="outline" onClick={onClose}>Cancel</Button>
      <Button disabled={!ready} onClick={review}>Review assignment</Button>
    </DialogFooter>
  </>;
}

export function WardAssignmentForm({ user, canRead, canWrite, proofReady, refreshProof, onClose, onBusyChange }) {
  const [review, setReview] = useState(null);
  const action = useCreateManagedGrant({ user, enabled: canWrite, onBusyChange, refreshProof, api: wardAssignmentApi });
  const finished = action.saved || action.unknown;
  const expired = !proofReady && !finished && !action.busy;
  return <>
    <DialogHeader>
      <DialogTitle>{action.saved ? 'Ward assigned' : review ? 'Review assignment' : 'Assign ward'}</DialogTitle>
      <DialogDescription>Assign a practitioner to a ward. Clinical permissions are managed separately.</DialogDescription>
    </DialogHeader>
    {!canRead ? <p role="status">Checking access…</p> : expired ? <p role="alert">Confirm your credentials again.</p>
      : review ? <>
        <p>{review.staff.label} · {review.role.label}</p>
        <p>{review.ward.label}{review.primary ? ' · Replaces any current primary ward' : ''}</p>
        {!finished && <DialogFooter>
          <Button variant="outline" disabled={action.busy} onClick={() => setReview(null)}>Back to choices</Button>
          <Button disabled={!canWrite || action.busy} onClick={() => action.create(review)}>{action.busy ? 'Saving…' : 'Confirm assignment'}</Button>
        </DialogFooter>}
      </> : <WardEditor user={user} enabled={canWrite} onReview={setReview} onClose={onClose} />}
    {canRead && action.error && <p role="alert" className="text-sm text-destructive">{action.error}</p>}
    {(finished || !canRead || expired) && <DialogFooter><Button onClick={onClose} disabled={action.busy}>{action.saved ? 'Done' : 'Close'}</Button></DialogFooter>}
  </>;
}
