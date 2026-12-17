import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useDeploymentProfile } from '@/hooks/useSystemQueries';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { AppointmentChoices, StaffSearch } from './GrantChoices';
import { permissionAssignmentApi, permissionChoices, reviewPermission } from './permissionAssignment';
import { useCreateManagedGrant } from './useAuthorityAppointment';

function PermissionEditor({ user, enabled, draft, setDraft, onReview, onClose }) {
  const id = useId();
  const profile = useDeploymentProfile();
  const [error, setError] = useState('');
  const options = permissionChoices(user, profile.data);
  const edit = patch => { setDraft(previous => ({ ...previous, ...patch })); setError(''); };
  const submit = event => {
    event.preventDefault();
    if (!enabled || profile.isFetching) return;
    try { onReview(reviewPermission(user, profile.data, draft)); }
    catch (failure) { setError(failure.message); }
  };
  if (profile.isLoading) return <p role="status">Checking available services…</p>;
  if (profile.isError || !options.length) return <>
    <p role="alert">Available permissions could not be verified.</p>
    <Button type="button" variant="outline" onClick={() => profile.refetch()}>Retry</Button>
  </>;
  return <>
    <StaffSearch search={draft.search} onSearch={search => edit({ search, staff: null })} />
    {draft.staff ? <div className="flex items-center justify-between gap-2">
      <p className="min-w-0 break-words">{draft.staff.label}</p>
      <Button variant="outline" size="sm" onClick={() => edit({ staff: null })}>Change staff member</Button>
    </div> : <AppointmentChoices key={hashQueryValue(draft.search)} user={user} kind="staff" excludeSelf
      enabled={enabled} search={draft.search} onSelect={staff => edit({ staff })} />}
    <form className="grid min-w-0 gap-4" onSubmit={submit}>
      <div className="grid min-w-0 gap-2">
        <Label htmlFor={id}>Permission</Label>
        <select id={id} className="h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm"
          value={draft.choice} onChange={event => edit({ choice: event.target.value })} required>
          <option value="">Choose a permission</option>
          {options.map(row => <option key={row.key} value={row.key}>{row.label}</option>)}
        </select>
        <p className="text-sm text-muted-foreground">Clinical and ward services require an active practitioner profile. Assign each permission separately.</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-2"><Label htmlFor={id + '-reason'}>Reason code</Label>
          <Input id={id + '-reason'} required maxLength={48} value={draft.reason} onChange={event => edit({ reason: event.target.value })} /></div>
        <div className="grid gap-2"><Label htmlFor={id + '-end'}>End (UTC, optional)</Label>
          <Input id={id + '-end'} type="datetime-local" value={draft.end} onChange={event => edit({ end: event.target.value })} /></div>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={!enabled || profile.isFetching || !draft.staff || !draft.choice}>Review permission</Button>
      </DialogFooter>
    </form>
  </>;
}

function PermissionReview({ review, action, enabled, onBack }) {
  const [confirmed, setConfirmed] = useState(false);
  const id = useId();
  const { option, staff, body } = review;
  return <>
    <dl className="grid gap-3 text-sm [overflow-wrap:anywhere] sm:grid-cols-2">
      <div><dt className="text-muted-foreground">Staff member</dt><dd>{staff.label}</dd><dd>{staff.userId}</dd></div>
      <div><dt className="text-muted-foreground">Facility</dt><dd>{review.facility} · Facility-wide</dd></div>
      <div><dt className="text-muted-foreground">Permission</dt><dd>{option.label}</dd><dd>{option.permission}</dd></div>
      <div><dt className="text-muted-foreground">Linked service</dt><dd>{option.features.join(', ') || 'None'}</dd></div>
      <div><dt className="text-muted-foreground">Reason code</dt><dd>{body.reason_code}</dd></div>
      <div><dt className="text-muted-foreground">Effective when saved</dt>
        <dd>{body.ends_at ? 'Until ' + body.ends_at.slice(0, 16).replace('T', ' ') + ' UTC' : 'No end date'}</dd></div>
    </dl>
    {option.visibility && <div className="flex items-start gap-2">
      <Checkbox id={id} checked={confirmed} disabled={action.busy} onCheckedChange={value => setConfirmed(value === true)} />
      <Label htmlFor={id}>I authorize patient visibility at the {option.visibility.replaceAll('_', ' ')} level.</Label>
    </div>}
    <DialogFooter>
      <Button type="button" variant="outline" disabled={action.busy} onClick={onBack}>Back to choices</Button>
      <Button type="button" disabled={!enabled || action.busy || (!!option.visibility && !confirmed)}
        onClick={() => action.create(review)}>{action.busy ? 'Saving…' : 'Grant permission'}</Button>
    </DialogFooter>
  </>;
}

export function PermissionForm({ user, canRead, canWrite, proofReady, refreshProof, onClose, onReviewGrants, onBusyChange }) {
  const [draft, setDraft] = useState({ search: '', choice: '', reason: '', end: '', staff: null });
  const [review, setReview] = useState(null);
  const action = useCreateManagedGrant({ user, enabled: canWrite, onBusyChange, refreshProof, api: permissionAssignmentApi });
  const finished = action.unknown || !!action.saved;
  const expired = !proofReady && !action.busy && !finished;
  return <>
    <DialogHeader>
      <DialogTitle>{action.saved ? 'Permission granted' : review ? 'Review permission' : 'Assign permission'}</DialogTitle>
      <DialogDescription>Assign one facility-wide permission to a staff member.</DialogDescription>
    </DialogHeader>
    {!canRead ? <p role="status">Checking access…</p>
      : expired ? <p role="alert">Close this review and confirm your credentials again.</p>
      : action.saved ? <p role="status">{review.staff.label} can use this permission after signing in again.
        {action.refreshFailed && ' Refresh the grant list when available.'}</p>
      : action.unknown ? null
      : review ? <PermissionReview review={review} action={action} enabled={canWrite} onBack={() => setReview(null)} />
      : <PermissionEditor user={user} enabled={canWrite} draft={draft} setDraft={setDraft} onReview={setReview} onClose={onClose} />}
    {canRead && action.error && <p role="alert" className="text-sm text-destructive">{action.error}</p>}
    {(finished || expired || !canRead) && <DialogFooter>
      {canRead && action.unknown && <Button variant="outline" onClick={onReviewGrants}>Review permission assignments</Button>}
      <Button onClick={onClose} disabled={action.busy}>{action.saved ? 'Done' : 'Close'}</Button>
    </DialogFooter>}
  </>;
}
