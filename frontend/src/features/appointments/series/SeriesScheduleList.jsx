import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { currentNetworkPrincipal } from '@/lib/api/v2/networkAccessGuard';
import {
  acknowledgeWriteReview, appointmentScheduleRecoveryCandidate, assertExactWriteRecoveryReviewCurrent,
  getWriteUncertaintySnapshot, subscribeWriteUncertainty,
} from '@/lib/api/v2/writeUncertainty';
import { Table, TableBody, TableCell, TableColumn, TableHeader, TableRow } from '@/shared/components/boardui/Table';
import { useScopedNotifications } from '@/shared/hooks/useScopedNotifications';
import { canWriteSeriesOnNetwork, hasFreshSeriesRead, useScheduledSeries } from './hooks';
import { formatSeriesTime } from './model';
import { scheduledSeriesApi } from './scheduledSeriesApi';

const stateLabels = { staged: 'Awaiting booking', booked: 'Booked', cancelled: 'Revoked', blocked: 'Booking blocked' };
const reasonLabels = new Map([
  ['authority_stale', 'The authority for this plan is no longer current.'],
  ['execution_expired', 'The booking deadline passed.'],
]);
const stateLabel = (plan) => plan.state === 'staged' && plan.blocking_reason ? 'Cannot run' : stateLabels[plan.state];

export function SeriesScheduleStatus({ plan }) {
  return <>
    <p>{stateLabel(plan)}</p>
    {(plan.state === 'blocked' || plan.blocking_reason) && <p className="text-sm text-muted-foreground">{reasonLabels.get(plan.blocking_reason || plan.failure_code) || 'The booking could not proceed under the reviewed plan.'}</p>}
    {plan.booking_series_id && <Link className="text-sm text-primary underline" to={`/appointments/series/${plan.booking_series_id}`}>Review booked appointment group</Link>}
  </>;
}

function ReviewedScheduleTimes({ plan }) {
  return <>
    <p className="text-sm">Booking attempt at {formatSeriesTime(plan.execute_at)} · Deadline {formatSeriesTime(plan.expires_at)}</p>
    <ol className="grid gap-2 text-sm" aria-label="Reviewed appointment times">{plan.occurrences.map((slot) => <li key={slot.starts_at} className="grid gap-1 rounded-lg border px-3 py-2">
      <span>{formatSeriesTime(slot.starts_at)} to {formatSeriesTime(slot.ends_at)}</span>
      <span className="break-all text-muted-foreground">{slot.practitioner_user_id ? `Clinician ID ${slot.practitioner_user_id}` : 'Assigned at check-in'}</span>
    </li>)}</ol>
  </>;
}

function currentReview(review) {
  if (!review?.lease.isCurrent() || review.signal.aborted) return null;
  try {
    assertExactWriteRecoveryReviewCurrent(review.response, review.entryId);
    return review;
  } catch {
    return null;
  }
}

function ScheduleReceiptRecovery({ patientId, scope, busy }) {
  const capture = useScopedNotifications(scope);
  const network = useReadOnlyMode({ optional: true });
  const barrier = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  const [candidateId, setCandidateId] = useState(null);
  const [state, setState] = useState({ phase: 'idle' });
  const operation = useRef(null);
  const heading = useRef(null);
  const canLocate = network?.networkConfirmed === true && network.canRead === true
    && !barrier.unavailable && barrier.entries.length > 0;

  useEffect(() => {
    if (!canLocate) return;
    let current = true;
    appointmentScheduleRecoveryCandidate(patientId).then((candidate) => {
      if (current) setCandidateId(candidate?.entryId ?? null);
    }).catch(() => { if (current) setCandidateId(null); });
    return () => { current = false; };
  }, [barrier.entries, canLocate, patientId, scope]);
  useEffect(() => () => operation.current?.controller.abort(), []);
  useEffect(() => {
    if (state.phase === 'review' && currentReview(state.review)) heading.current?.focus();
  }, [state.phase, state.review]);

  async function run(work, phase) {
    if (busy || operation.current?.lease.isCurrent()) return;
    operation.current?.controller.abort();
    const controller = new AbortController();
    const { signal } = controller;
    const lease = capture();
    if (!lease.isCurrent()) return;
    const opened = { controller, lease };
    operation.current = opened;
    setState((current) => ({ ...current, phase, lease }));
    const current = () => operation.current === opened && !signal.aborted && lease.isCurrent();
    try {
      const next = await work(signal, current, lease);
      if (current()) setState({ ...next, lease });
    } catch {
      if (current()) setState({ phase: 'failed', lease });
    } finally {
      if (operation.current === opened) operation.current = null;
    }
  }

  function find() {
    return run(async (signal, current, lease) => {
      const candidate = await appointmentScheduleRecoveryCandidate(patientId);
      if (!current()) return null;
      if (!candidate || candidate.entryId !== candidateId) return { phase: 'failed' };
      const principal = currentNetworkPrincipal();
      const response = await scheduledSeriesApi.receipt({ patientId, principal, requestId: candidate.requestId }, { signal });
      if (!current()) return null;
      assertExactWriteRecoveryReviewCurrent(response, candidate.entryId);
      return { phase: 'review', review: { response, entryId: candidate.entryId, lease, signal } };
    }, 'finding');
  }

  function acknowledge(review) {
    return run(async () => {
      assertExactWriteRecoveryReviewCurrent(review.response, review.entryId);
      await acknowledgeWriteReview(review.entryId, currentNetworkPrincipal());
      return { phase: 'acknowledged' };
    }, 'acknowledging');
  }

  const phase = state.lease?.isCurrent() ? state.phase : 'idle';
  if (phase === 'acknowledged') return <p role="status" className="text-sm">Original scheduling request reviewed.</p>;
  if (!canLocate || !barrier.entries.some(({ id }) => id === candidateId)) return null;
  const review = currentReview(state.review);
  const working = busy || phase === 'finding' || phase === 'acknowledging';
  if (!review) return <div className="grid gap-2">
    <Button type="button" variant="outline" className="justify-self-start" disabled={working} onClick={find}>
      {phase === 'finding' ? 'Checking original scheduling request…' : 'Check original scheduling request'}
    </Button>
    {phase === 'failed' && <p role="alert">The original scheduling request could not be confirmed.</p>}
  </div>;

  const plan = review.response.data.schedule;
  return <section className="grid gap-3 rounded-xl border p-4" aria-label="Original scheduling request">
    <h3 ref={heading} tabIndex={-1} className="font-semibold">Original scheduling request found</h3>
    <SeriesScheduleStatus plan={plan} />
    <ReviewedScheduleTimes plan={plan} />
    <Button type="button" variant="outline" className="justify-self-start" disabled={working} onClick={() => acknowledge(review)}>Acknowledge original scheduling request</Button>
  </section>;
}

function ScheduleDetails({ plan, canRevoke, busy, revokeError, onRevoke, onClose }) {
  const [confirm, setConfirm] = useState(false);
  return <section className="grid gap-3 rounded-xl border p-4" aria-label="Scheduled booking details">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="grid gap-1"><h3 className="font-semibold">Scheduled booking details</h3><SeriesScheduleStatus plan={plan} /></div>
      <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onClose}>Close details</Button>
    </div>
    <ReviewedScheduleTimes plan={plan} />
    {revokeError && <Alert variant="destructive"><AlertDescription>{revokeError}</AlertDescription></Alert>}
    {canRevoke && plan.state === 'staged' && !revokeError && (confirm ? <>
      <p className="text-sm">Revoke permission to book these appointments?</p>
      <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={busy} onClick={() => setConfirm(false)}>Keep scheduled booking</Button><Button type="button" variant="destructive" disabled={busy} onClick={onRevoke}>{busy ? 'Revoking…' : 'Confirm revocation'}</Button></div>
    </> : <Button type="button" variant="outline" className="justify-self-start" onClick={() => setConfirm(true)}>Revoke scheduled booking</Button>)}
  </section>;
}

function ScheduleList({ patientId, scope, onBusy }) {
  const [pages, setPages] = useState([null]);
  const [selected, setSelected] = useState(null);
  const [revokeError, setRevokeError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const active = useRef(null);
  const network = useReadOnlyMode({ optional: true });
  const canRevoke = canWriteSeriesOnNetwork(network);
  const query = useScheduledSeries(scope, patientId, pages.at(-1));
  const fresh = hasFreshSeriesRead(query);
  const rows = fresh ? query.data.data : [];
  const plan = rows.find(({ id }) => id === selected);
  useEffect(() => () => active.current?.abort(), []);

  async function revoke() {
    if (!canWriteSeriesOnNetwork(network) || active.current || !plan || plan.state !== 'staged') return;
    const controller = new AbortController(); active.current = controller;
    setBusy(true); onBusy(true); setNotice(null); setRevokeError(null);
    try {
      await scheduledSeriesApi.revoke(plan.id, { signal: controller.signal });
      if (!controller.signal.aborted) setNotice('Scheduled booking revoked.');
    } catch (error) {
      if (!controller.signal.aborted) {
        const unknown = !error.status || error.status >= 500 || String(error.data?.error?.code || '').endsWith('_unconfirmed');
        setRevokeError(unknown ? 'Revocation may have been recorded. Check the current status below.' : 'Revocation could not be confirmed. Check the current status below.');
      }
    } finally {
      if (!controller.signal.aborted) {
        await query.refetch();
        if (!controller.signal.aborted) { setBusy(false); onBusy(false); }
      }
      active.current = null;
    }
  }

  function select(id) { setSelected(id); setNotice(null); setRevokeError(null); }
  function page(next) { setPages(next); select(null); }

  return <div className="grid gap-4">
    <ScheduleReceiptRecovery patientId={patientId} scope={scope} busy={busy} />
    <Button type="button" variant="outline" className="justify-self-start" disabled={query.isFetching || busy} onClick={() => query.refetch()}>Refresh scheduled bookings</Button>
    {notice && <p role="status" className="text-sm font-medium">{notice}</p>}
    {query.isError ? <Alert variant="destructive"><AlertDescription>Current scheduled bookings could not be loaded.</AlertDescription></Alert>
      : !fresh ? <p role="status" className="text-sm text-muted-foreground">Checking scheduled bookings…</p>
        : rows.length === 0 ? <p className="text-sm text-muted-foreground">You have no scheduled bookings for this patient.</p>
          : <Table aria-label="Scheduled appointment bookings" size="sm" selectionMode="none">
            <TableHeader><TableColumn isRowHeader>Attempt (UTC)</TableColumn><TableColumn>Status</TableColumn><TableColumn>Plan</TableColumn></TableHeader>
            <TableBody items={rows}>{(row) => <TableRow id={row.id}>
              <TableCell>{formatSeriesTime(row.execute_at)}</TableCell><TableCell>{stateLabel(row)}</TableCell><TableCell><Button type="button" size="sm" variant="outline" disabled={busy} aria-label={`Review plan to book at ${formatSeriesTime(row.execute_at)}`} onClick={() => select(row.id)}>Review</Button></TableCell>
            </TableRow>}</TableBody>
          </Table>}
    {fresh && (pages.length > 1 || query.data.page.has_next) && <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" disabled={busy || pages.length < 2} onClick={() => page(pages.slice(0, -1))}>Previous page</Button>
      <Button type="button" variant="outline" disabled={busy || !query.data.page.has_next} onClick={() => page([...pages, query.data.page.next_cursor])}>Next page</Button>
    </div>}
    {plan && <ScheduleDetails key={`${plan.id}:${canRevoke}`} plan={plan} canRevoke={canRevoke} busy={busy} revokeError={revokeError} onRevoke={revoke} onClose={() => select(null)} />}
  </div>;
}

export function SeriesScheduleListEntry({ context, scope }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return <Dialog open={open} onOpenChange={(next) => { if (!busy) setOpen(next); }}>
    <DialogTrigger asChild><Button type="button" variant="outline">Scheduled bookings</Button></DialogTrigger>
    <DialogContent className="max-h-[90dvh] grid-cols-1 overflow-y-auto sm:max-w-[min(42rem,calc(100%-2rem))]">
      <DialogHeader className="text-left">
        <DialogTitle className="pr-6">Scheduled bookings</DialogTitle>
        <DialogDescription className="[overflow-wrap:anywhere]">Your reviewed plans for {context.patientName || 'the selected patient'}.</DialogDescription>
      </DialogHeader>
      {open && <ScheduleList scope={scope} patientId={context.patientId} onBusy={setBusy} />}
    </DialogContent>
  </Dialog>;
}
