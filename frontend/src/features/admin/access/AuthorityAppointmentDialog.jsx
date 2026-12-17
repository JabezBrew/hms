import { useId, useRef, useState, useSyncExternalStore } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { AppointmentChoices, StaffSearch } from './GrantChoices';
import { useSystemCapabilities } from '@/hooks/useSystemQueries';
import { WardAssignmentForm } from './WardAssignmentForm';
import { PermissionForm } from './PermissionForm';
import { canAssignServices } from './permissionAssignment';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { getWriteUncertaintySnapshot, subscribeWriteUncertainty } from '@/lib/api/v2/writeUncertainty';
import { appointmentInput } from './authorityAppointment';
import { AppointmentCredentialAction } from './AppointmentCredentialAction';
import { useAppointmentProof, useCreateManagedGrant } from './useAuthorityAppointment';

const effectiveTime = value => value ? `${new Date(value).toISOString().slice(0, 16).replace('T', ' ')} UTC` : null;
const focusHeading = node => node?.focus();

function AppointmentSummary({ review, saved }) {
  return <section className="grid gap-2">
    <h3 tabIndex={-1} ref={focusHeading} className="text-sm font-medium">Review appointment details</h3>
    <dl className="grid gap-3 rounded-lg border p-4 text-sm [overflow-wrap:anywhere] sm:grid-cols-2">
      <div><dt className="text-muted-foreground">Staff member</dt><dd>{review.staff.label}</dd>
        <dt className="mt-1 text-muted-foreground">Staff reference</dt><dd>{review.staff.userId}</dd></div>
      <div><dt className="text-muted-foreground">Position</dt><dd>{review.position.label}</dd></div>
      <div><dt className="text-muted-foreground">Source organization unit</dt><dd>{review.position.unitName}</dd></div>
      <div><dt className="text-muted-foreground">Appointment type</dt><dd>{review.body.appointment_type}</dd></div>
      <div><dt className="text-muted-foreground">Start</dt><dd>{effectiveTime(saved?.starts_at || review.body.starts_at) || 'When saved'}</dd></div>
      <div><dt className="text-muted-foreground">End</dt><dd>{effectiveTime(review.body.ends_at) || 'No end date'}</dd></div>
    </dl>
  </section>;
}

const emptyDraft = { position: null, staff: null, search: '', type: '', start: '', end: '' };
function AppointmentEditor({ user, ready, draft, setDraft, onReview, onClose }) {
  const id = useId();
  const { position, staff, search, type, start, end } = draft;
  const [error, setError] = useState('');
  const edit = (field, value) => { setDraft(previous => ({ ...previous, [field]: value })); setError(''); };
  const submit = event => {
    event.preventDefault();
    try { onReview({ position, staff, body: appointmentInput({ position, staff, type, start, end }) }); }
    catch (problem) { setError(problem.message); }
  };
  return <>
    <section className="grid gap-2" aria-label="Choose a position">
      <AppointmentChoices user={user} kind="positions" enabled={ready} selected={position} onSelect={row => edit('position', row)} />
      {position && <p role="status" className="text-sm">Selected position · {position.label} · {position.unitName}</p>}
    </section>
    <section className="grid gap-2" aria-label="Choose a staff member">
      <StaffSearch search={search} onSearch={term => edit('search', term)} />
      <AppointmentChoices key={hashQueryValue(search)} user={user} kind="staff" enabled={ready} search={search} selected={staff} onSelect={row => edit('staff', row)} />
      {staff && <p role="status" className="text-sm">Selected staff member · {staff.label}</p>}
    </section>
    <form className="grid gap-4" onSubmit={submit}>
      <div className="grid gap-2"><Label htmlFor={`${id}-type`}>Appointment type</Label>
        <Input id={`${id}-type`} value={type} maxLength={48} required onChange={event => edit('type', event.target.value)} /></div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-2"><Label htmlFor={`${id}-start`}>Start (UTC)</Label>
          <Input id={`${id}-start`} type="datetime-local" value={start} onChange={event => edit('start', event.target.value)} aria-describedby={`${id}-start-note`} />
          <p id={`${id}-start-note`} className="text-xs text-muted-foreground">Leave blank to start when saved.</p></div>
        <div className="grid gap-2"><Label htmlFor={`${id}-end`}>End (UTC)</Label>
          <Input id={`${id}-end`} type="datetime-local" value={end} onChange={event => edit('end', event.target.value)} /></div>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={!ready}>Review appointment</Button>
      </DialogFooter>
    </form>
  </>;
}

function AppointmentForm({ user, canRead, canWrite, proofReady, refreshProof, onClose, onReviewGrants, onBusyChange }) {
  const [draft, setDraft] = useState(emptyDraft);
  const [review, setReview] = useState(null);
  const action = useCreateManagedGrant({ user, enabled: canWrite, onBusyChange, refreshProof });
  const needsProof = !proofReady && !action.busy && !action.saved && !action.unknown;
  const title = action.saved ? 'Authority appointment saved' : 'Create authority appointment';
  return <>
    <DialogHeader>
      <DialogTitle>{title}</DialogTitle>
      <DialogDescription>Appoint a staff member to an existing position in its organization unit.</DialogDescription>
    </DialogHeader>
    {!canRead ? <p role="status">Checking current access…</p>
      : needsProof ? <p role="status">Close this review and confirm your current credentials.</p>
      : review ? <AppointmentSummary review={review} saved={action.saved} />
      : <AppointmentEditor {...{ user, draft, setDraft, onClose }} ready={canWrite} onReview={setReview} />}
    {canRead && action.saved && <div role="status">
      <p>{action.refreshFailed ? 'The appointment is saved. Refresh the grant list when it is available.' : 'The appointment is confirmed.'}</p>
    </div>}
    {canRead && action.error && <Alert variant="destructive">
      <AlertTitle>{action.unknown ? 'Appointment status unknown' : 'Appointment could not be saved'}</AlertTitle>
      <AlertDescription>{action.error}</AlertDescription>
    </Alert>}
    {canRead && !needsProof && review && !action.saved && !action.unknown &&
      <DialogFooter>
        <Button type="button" variant="outline" disabled={action.busy} onClick={() => setReview(null)}>Back to choices</Button>
        <Button type="button" disabled={!canWrite || action.busy} onClick={() => { void action.create(review); }}>
          {action.busy ? 'Saving…' : 'Create appointment'}
        </Button>
      </DialogFooter>}
    {(!canRead || needsProof || action.saved || action.unknown) && <DialogFooter>
      {canRead && action.unknown && <Button type="button" variant="outline" onClick={onReviewGrants}>Review authority appointments</Button>}
      <Button type="button" disabled={action.busy} onClick={onClose}>{canRead && action.saved ? 'Done' : 'Close'}</Button>
    </DialogFooter>}
  </>;
}

function GrantCreateAction({ Form, label, user, canRead, canWrite, proofReady, refreshProof, blocked, fallback, onReviewGrants }) {
  const [open, setOpen] = useState(false);
  const opener = useRef(null);
  const busy = useRef(false);
  const barrier = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  const available = canWrite && !barrier.unavailable && barrier.entries.length === 0;
  const close = () => { if (!busy.current) setOpen(false); };
  return <Dialog open={open} onOpenChange={next => { if (next) { if (available && proofReady && !blocked) setOpen(true); } else close(); }}>
    {proofReady && <DialogTrigger asChild><Button ref={opener} type="button" disabled={blocked || !available}>{label}</Button></DialogTrigger>}
    {open && <DialogContent className="max-h-[90dvh] min-w-0 overflow-y-auto sm:max-w-xl"
      onEscapeKeyDown={event => { if (busy.current) event.preventDefault(); }}
      onInteractOutside={event => { if (busy.current) event.preventDefault(); }}
      onCloseAutoFocus={event => {
        if (event.currentTarget.isConnected) { event.preventDefault(); return; }
        if (opener.current?.isConnected && !opener.current.disabled) return;
        event.preventDefault();
        const refresh = fallback.current;
        if (refresh?.isConnected && !refresh.disabled) refresh.focus();
        else refresh?.closest('main')?.focus();
      }}>
      <Form {...{ user, canRead, proofReady, refreshProof }} canWrite={available && proofReady} onClose={close}
        onBusyChange={value => { busy.current = value; }} onReviewGrants={() => { onReviewGrants(); close(); }} />
    </DialogContent>}
  </Dialog>;
}

function AssignWardAction(props) {
  const profile = useSystemCapabilities({ enabled: props.canRead && props.proofReady });
  if (!props.canRead || profile.isError || profile.data?.facility_id !== props.user.accessContext.facility_id
    || profile.data?.features?.wards !== true) return null;
  return <GrantCreateAction Form={WardAssignmentForm} label="Assign ward" {...props} />;
}

export function AuthorityAppointmentAction({ user, canWrite, reauthenticate, blocked, ...props }) {
  const proof = useAppointmentProof(user, canWrite);
  return <>
    {!proof.ready && <AppointmentCredentialAction key={`proof:${proof.scope}`} user={user}
      label={canAssignServices(user) ? 'Confirm access credentials' : undefined} reauthenticate={reauthenticate} refresh={proof.refresh} disabled={blocked || !canWrite || proof.checking} />}
    {canAssignServices(user) && <GrantCreateAction Form={PermissionForm} label="Assign permission" key={`assign:${proof.scope}`} {...props} {...{ user, canWrite, blocked }}
      onReviewGrants={() => props.onReviewGrants('permission_assignment')} proofReady={proof.ready} refreshProof={proof.refresh} />}
    {canAssignServices(user) && <AssignWardAction key={`ward:${proof.scope}`} {...props} {...{ user, canWrite, blocked }}
      proofReady={proof.ready} refreshProof={proof.refresh} />}
    <GrantCreateAction Form={AppointmentForm} label="New authority appointment" key={`create:${proof.scope}`} {...props} {...{ user, canWrite, blocked }}
      proofReady={proof.ready} refreshProof={proof.refresh} />
  </>;
}
