import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { acknowledgeWriteReview, getWriteUncertaintySnapshot, referralScheduleCommandRecoveryCandidate, subscribeWriteUncertainty } from '@/lib/api/v2/writeUncertainty';
import { getOriginalReferralBooking } from './booking';

const formatWhen = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' });
const bookingTime = booking => `${formatWhen.format(new Date(booking.starts_at))} to ${formatWhen.format(new Date(booking.ends_at))} UTC`;

function isCurrent(review) {
  if (!review) return false;
  try { review.assertCurrent(); return true; }
  catch { return false; }
}

export function ReferralScheduleRecovery({ target, access, frozen, busy, onReplay, onResolved }) {
  const attempt = useRef(null);
  const receiptRead = useRef(null);
  const [state, setState] = useState({ busy: false, reviewed: null, error: null });
  const snapshot = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  useLayoutEffect(() => () => {
    attempt.current?.abort();
    receiptRead.current?.abort();
  }, []);

  async function find() {
    if (attempt.current || busy) return;
    const controller = new AbortController();
    const { signal } = controller;
    receiptRead.current?.abort();
    attempt.current = controller;
    setState({ busy: true, reviewed: null, error: null });
    try {
      const candidate = await referralScheduleCommandRecoveryCandidate(target);
      if (signal.aborted) return;
      if (!candidate) throw new Error('No original booking request is available for this referral.');
      const reviewed = await getOriginalReferralBooking(target, access.principal.id, candidate.requestId, signal);
      if (signal.aborted) return;
      if (!getWriteUncertaintySnapshot().entries.some(entry => entry.id === candidate.entryId && entry.reviewed)) {
        throw new Error('The original receipt could not be matched to the earlier booking.');
      }
      receiptRead.current = controller;
      setState({ busy: false, reviewed: { ...reviewed, signal, entryId: candidate.entryId }, error: null });
    } catch {
      if (!signal.aborted) setState({ busy: false, reviewed: null, error: 'The original booking could not be confirmed. Keep the earlier booking unresolved.' });
    } finally {
      attempt.current = null;
    }
  }

  const reviewed = isCurrent(state.reviewed) && snapshot.entries.some(entry => entry.id === state.reviewed.entryId && entry.reviewed) ? state.reviewed : null;
  async function acknowledge() {
    if (!reviewed || state.busy || busy) return;
    setState({ busy: true, reviewed, error: null });
    try {
      reviewed.assertCurrent();
      await acknowledgeWriteReview(reviewed.entryId, access.principal);
      if (!reviewed.signal.aborted) onResolved();
    } catch {
      if (!reviewed.signal.aborted) setState({ busy: false, reviewed: null, error: 'Current receipt access could not be confirmed. Check the original booking again.' });
    }
  }

  return <section className="space-y-3" aria-label="Original referral booking">
    {reviewed ? <>
      <p role="status">Original booking: {bookingTime(reviewed.receipt.appointment)}.</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" asChild><Link to={`/appointments/${reviewed.receipt.appointment.id}`}>Open booked appointment</Link></Button>
        <Button type="button" disabled={state.busy || busy} onClick={acknowledge}>Acknowledge original booking</Button>
      </div>
    </> : <>
      {frozen && <p className="text-sm">Reviewed booking: {bookingTime(frozen)}.</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={state.busy || busy} onClick={find}>{state.busy ? 'Checking original booking…' : 'Check original booking'}</Button>
        {frozen && access.canWrite && <Button type="button" variant="outline" disabled={state.busy || busy} onClick={onReplay}>Retry exact reviewed booking</Button>}
      </div>
    </>}
    {state.error && <p role="alert">{state.error}</p>}
  </section>;
}
