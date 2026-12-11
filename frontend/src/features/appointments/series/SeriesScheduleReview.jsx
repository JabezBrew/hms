import { useId, useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { buildSeriesPayload, formatSeriesTime } from './model';

const utcInput = (value) => Date.parse(`${value}Z`);

function buildSchedule(context, rows, executeAt, expiresAt) {
  const now = Date.now();
  const original = buildSeriesPayload(context, rows, crypto.randomUUID(), now);
  const execute = utcInput(executeAt);
  const expires = utcInput(expiresAt);
  if (!(now < execute && execute < expires && expires <= Date.parse(original.occurrences[0].starts_at))) {
    throw new Error('Choose a future booking time and a later deadline, no later than the first appointment.');
  }
  const selected = new Map(rows.map((row) => [JSON.stringify([row.session_id, row.start, row.end]), row]));
  const occurrences = original.occurrences.map(({ session_id, starts_at, ends_at, overbook_reason }) => {
    const slot = selected.get(JSON.stringify([session_id, starts_at, ends_at]));
    if (slot?.requires_overbook || overbook_reason || slot?.practitioner_user_id === undefined) {
      throw new Error('Choose available slots with confirmed clinician assignment and regular capacity.');
    }
    return { session_id, practitioner_user_id: slot.practitioner_user_id, starts_at, ends_at };
  });
  return { ...original, execute_at: new Date(execute).toISOString(), expires_at: new Date(expires).toISOString(), occurrences };
}

export function SeriesScheduleReview({ context, rows, action, canSchedule, canRetry, onSubmit, onBack, draft, setDraft }) {
  const id = useId();
  const [validation, setValidation] = useState(null);
  const { executeAt, expiresAt, review } = draft;
  const sessionNames = new Map(rows.map((row) => [row.session_id, row.session_name]));
  const edit = (patch) => { setDraft({ ...draft, ...patch }); setValidation(null); };

  function beginReview() {
    if (!canSchedule) return;
    try {
      edit({ review: buildSchedule(context, rows, executeAt, expiresAt) });
    } catch (error) {
      setValidation(error.message);
    }
  }

  return <section aria-label="Schedule exact booking" className="grid gap-3 rounded-xl border p-4">
    <h3 className="text-sm font-semibold">Schedule exact booking</h3>
    {!review && <>
      <p className="text-sm text-muted-foreground">Choose when to attempt the booking and when permission to book expires. Slots remain available to other bookings in the meantime.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid min-w-0 gap-2"><Label htmlFor={`${id}-start`}>Book at (UTC)</Label><Input id={`${id}-start`} type="datetime-local" value={executeAt} disabled={!canSchedule} onChange={(event) => edit({ executeAt: event.target.value })} /></div>
        <div className="grid min-w-0 gap-2"><Label htmlFor={`${id}-end`}>Deadline (UTC)</Label><Input id={`${id}-end`} type="datetime-local" value={expiresAt} disabled={!canSchedule} onChange={(event) => edit({ expiresAt: event.target.value })} /></div>
      </div>
    </>}
    {review && <>
      <p className="text-sm font-medium">Booking attempt at {formatSeriesTime(review.execute_at)} · Deadline {formatSeriesTime(review.expires_at)}</p>
      <ol aria-label="Exact slots and clinician assignments" className="grid gap-2 text-sm">
        {review.occurrences.map((slot) => <li key={slot.starts_at} className="grid gap-1 rounded-lg border px-3 py-2">
          <span className="font-medium">{sessionNames.get(slot.session_id)}</span>
          <span>{formatSeriesTime(slot.starts_at)} to {formatSeriesTime(slot.ends_at)}</span>
          <span className="break-all text-muted-foreground">{slot.practitioner_user_id === null ? 'Assigned at check-in' : slot.practitioner_user_id === context.practitionerId && context.practitionerName ? context.practitionerName : `Clinician ID ${slot.practitioner_user_id}`}</span>
        </li>)}
      </ol>
      <p className="text-sm text-muted-foreground">The system will book these exact slots together only if every slot is still eligible and available before the deadline.</p>
    </>}
    {!canSchedule && !action.unknown && <p role="status" className="text-sm text-muted-foreground">Scheduled booking is unavailable on the current connection or facility setting.</p>}
    {(validation || action.error) && <Alert variant="destructive">
      <AlertTitle>{action.unknown ? 'Scheduled booking status unknown' : 'Scheduled booking unavailable'}</AlertTitle>
      <AlertDescription>{validation || (action.unknown ? canRetry ? action.error.message : 'Check current status in Scheduled bookings.' : 'The facility or slot requirements could not be confirmed. Review the plan and try again.')}</AlertDescription>
    </Alert>}
    <div className="flex flex-wrap gap-2">
      {!action.unknown && <Button type="button" variant="outline" disabled={action.busy} onClick={review && canSchedule ? () => edit({ review: null }) : onBack}>{review && canSchedule ? 'Change booking times' : 'Return to appointment review'}</Button>}
      {review ? (action.unknown ? canRetry : canSchedule) && <Button type="button" disabled={action.busy} onClick={() => onSubmit(review)}>{action.busy ? 'Submitting…' : action.unknown ? 'Retry same scheduled booking' : 'Confirm scheduled booking'}</Button>
        : canSchedule && <Button type="button" disabled={!executeAt || !expiresAt} onClick={beginReview}>Review scheduled booking</Button>}
    </div>
  </section>;
}
