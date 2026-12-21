import { useCallback, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { appointmentKeys } from '@/features/appointments/hooks/useAppointmentQueries';
import { getWriteUncertaintySnapshot, subscribeWriteUncertainty } from '@/lib/api/v2/writeUncertainty';
import { keyWith } from '@/shared/lib/queryKeys';
import { bookClinicHandoff, getClinicHandoff, getClinicHandoffSlots, getLinkedAppointmentStatus, recheckClinicHandoff } from '../api/clinicHandoff';
import { TriageChoiceSelect, TriageClinicChoice } from './TriageClinicChoice';
import { TriageHandoffRecovery } from './TriageHandoffRecovery';

const initialChoices = { clinic: null, service: null, date: '', slotId: '', manual: false, start: '', reason: '' };
const queryOptions = { retry: false, gcTime: 0, refetchOnMount: 'always' };
const timeFormat = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' });
const today = () => new Date().toISOString().slice(0, 10);

function reviewedBooking(choices, slot) {
  const { clinic, service, manual, start, reason } = choices;
  if (!clinic || !service) return null;
  if (manual) {
    const time = Date.parse(start);
    const duration = service.default_duration_minutes;
    if (!(time > Date.now()) || !Number.isInteger(duration) || duration < 1 || duration > 1440 || !reason.trim()) return null;
    const ends = new Date(time + duration * 60_000);
    if (!Number.isFinite(ends.getTime())) return null;
    return {
      clinic_id: clinic.id,
      service_id: service.id,
      starts_at: new Date(time).toISOString(),
      ends_at: ends.toISOString(),
      manual_booking_reason: reason.trim(),
    };
  }
  if (!slot || (slot.status === 'overbook_available' && !reason.trim())) return null;
  return {
    clinic_id: clinic.id,
    service_id: service.id,
    session_id: slot.session_id,
    practitioner_user_id: slot.practitioner_user_id,
    starts_at: slot.start,
    ends_at: slot.end,
    ...(slot.status === 'overbook_available' ? { overbook_reason: reason.trim() } : {}),
  };
}

function useHandoffSubmission(entry, current, pendingHandoff, onPendingHandoff) {
  const client = useQueryClient();
  const request = useRef(null);
  const [state, setState] = useState(() => pendingHandoff?.entryId === entry.id ? { type: 'unknown', body: pendingHandoff.body } : { type: 'idle' });
  useLayoutEffect(() => () => request.current?.controller.abort(), []);

  async function save(body, review) {
    if (request.current) return;
    const controller = new AbortController();
    const work = { controller, dispatched: false };
    const { signal } = controller;
    request.current = work;
    setState({ type: 'checking' });
    try {
      if (review && !await recheckClinicHandoff(entry, review, signal)) {
        if (signal.aborted) return;
        setState({ type: 'changed' });
        void current.refetch();
        return 'changed';
      }
      if (signal.aborted) return;
      work.dispatched = true;
      setState({ type: 'saving' });
      const receipt = await bookClinicHandoff(entry, body, signal);
      if (signal.aborted) return;
      setState({ type: 'saved', receipt });
      onPendingHandoff(null);
      void client.invalidateQueries({ queryKey: appointmentKeys.all });
      void client.invalidateQueries({ queryKey: ['triage'] });
    } catch (error) {
      if (signal.aborted) return;
      const unknown = !review || (work.dispatched && (!error?.status || error.status >= 500 || error.data?.error?.code?.endsWith('_unconfirmed')));
      const type = unknown ? 'unknown' : error?.status === 403 ? 'denied' : 'changed';
      setState(unknown ? { type, body } : { type });
      if (unknown) onPendingHandoff({ entryId: entry.id, body });
      void current.refetch();
      return type;
    } finally {
      request.current = null;
    }
  }

  const acceptRecovered = (receipt) => {
    onPendingHandoff(null);
    setState({ type: 'saved', receipt });
  };
  return { save, state, request, acceptRecovered };
}

export function TriageClinicHandoffDialog({ entry, scope, trigger, onClose, pendingHandoff, onPendingHandoff }) {
  const query = useQuery({
    ...queryOptions,
    queryKey: keyWith('triage-handoff-current', scope, entry.id),
    queryFn: ({ signal }) => getClinicHandoff(entry, signal),
  });
  const { save, state, request, acceptRecovered } = useHandoffSubmission(entry, query, pendingHandoff, onPendingHandoff);
  const [choices, setChoices] = useState(initialChoices);
  const access = useReadOnlyMode({ optional: true });
  const barrier = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  const blocked = barrier.unavailable || barrier.entries.length > 0 || Boolean(pendingHandoff);
  const canWrite = access?.canWrite?.() !== false;
  const busy = state.type === 'checking' || state.type === 'saving';
  const unknown = state.type === 'unknown';
  const current = query.isSuccess && !query.isFetching ? query.data : undefined;

  const close = () => {
    if (request.current?.dispatched) return;
    request.current?.controller.abort();
    onClose();
  };
  const restoreFocus = (event) => {
    if (trigger?.isConnected) { event.preventDefault(); trigger.focus(); }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto" onCloseAutoFocus={restoreFocus}>
        <DialogHeader>
          <DialogTitle>Clinic Handoff</DialogTitle>
          <DialogDescription>{entry.patient_name}{entry.patient_identifier && ` · ${entry.patient_identifier}`}</DialogDescription>
        </DialogHeader>
        <HandoffDialogBody {...{ entry, scope, choices, setChoices, canWrite, blocked, query, current, state, busy, unknown, save, close }} />
        <TriageHandoffRecovery entry={entry} scope={scope} busy={busy} onRecovered={acceptRecovered} />
      </DialogContent>
    </Dialog>
  );
}

const appointmentStatus = {
  scheduled: 'The linked appointment is booked.',
  checked_in: 'The patient has checked in for the linked appointment.',
  completed: 'The linked appointment is complete.',
  cancelled: 'The linked appointment was cancelled. This handoff still links to that record. Use Schedule for a new appointment.',
};

function LinkedAppointmentStatus({ entry, appointmentId, scope }) {
  const status = useQuery({
    ...queryOptions,
    queryKey: keyWith('triage-linked-appointment', scope, entry.id, appointmentId),
    queryFn: ({ signal }) => getLinkedAppointmentStatus(entry, appointmentId, signal),
  });
  if (status.isPending || status.isFetching) return <p role="status">Checking the linked appointment…</p>;
  if (!status.isSuccess) return <p role="alert">The appointment is linked, but its current status could not be confirmed.</p>;
  return <p role="status">{appointmentStatus[status.data]}</p>;
}

function HandoffDialogBody({ entry, scope, choices, setChoices, canWrite, blocked, query, current, state, busy, unknown, save, close }) {
  const receipt = state.type === 'saved' ? state.receipt : current;
  if (unknown) {
    return <>
      <Alert><AlertDescription>The booking outcome is unconfirmed. Retry the same reviewed request to check or apply it once.</AlertDescription></Alert>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={close}>Close</Button>
        <Button type="button" disabled={!canWrite || query.isError || query.isFetching} onClick={() => save(state.body)}>Retry exact booking</Button>
      </DialogFooter>
    </>;
  }
  if (query.isError || state.type === 'denied') {
    const unavailable = query.error?.data?.error?.code === 'triage_handoff_source_changed';
    return <Alert variant="destructive"><AlertDescription>{unavailable ? 'This triage entry is unavailable for clinic booking.' : 'Current booking access could not be confirmed.'}</AlertDescription></Alert>;
  }
  if (receipt) {
    return <>
      {state.type === 'saved'
        ? <p role="status">Appointment linked to this triage assessment.</p>
        : <LinkedAppointmentStatus entry={entry} appointmentId={receipt.appointment_id} scope={scope} />}
      <DialogFooter><Button asChild><Link to={`/appointments/${receipt.appointment_id}`}>Open linked appointment</Link></Button></DialogFooter>
    </>;
  }
  if (current === undefined) return <p role="status">Confirming the triage handoff…</p>;
  if (!canWrite || blocked) return <Alert><AlertDescription>{!canWrite ? 'Clinic handoff is read-only.' : 'Review the earlier workflow change before booking.'}</AlertDescription></Alert>;
  return <HandoffBookingForm {...{ scope, choices, setChoices, busy, state, save, close }} />;
}

function HandoffBookingForm({ scope, choices, setChoices, busy, state, save, close }) {
  const dateId = useId();
  const reasonId = useId();
  const modeId = useId();
  const { clinic, service, date, slotId, manual, start, reason } = choices;
  const readSlots = Boolean(!manual && clinic && service && date && date >= today());
  const slots = useQuery({
    ...queryOptions,
    queryKey: keyWith('triage-handoff-slots', scope, clinic?.id, service?.id, date),
    queryFn: ({ signal }) => getClinicHandoffSlots({ clinic, service, date }, signal),
    enabled: readSlots,
  });
  const choicesForSlot = readSlots && slots.isSuccess && !slots.isFetching ? slots.data : [];
  const slot = choicesForSlot.find((option) => option.id === slotId);
  const body = reviewedBooking(choices, slot);
  const needsReason = manual || slot?.status === 'overbook_available';
  const select = useCallback((update) => setChoices((previous) => ({ ...previous, slotId: '', reason: '', ...update })), [setChoices]);
  const chooseClinic = useCallback((clinic) => select({ clinic }), [select]);
  const chooseService = useCallback((service) => select({ service }), [select]);

  const submit = async (event) => {
    event.preventDefault();
    if (!body || busy) return;
    const command = { ...body, client_request_id: crypto.randomUUID() };
    if (await save(command, { clinic, service, date, slot }) === 'changed') select({ start: '' });
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <TriageClinicChoice label="Clinic" kind="clinics" scope={scope} choice={clinic} onChange={chooseClinic} disabled={busy} />
      <TriageClinicChoice label="Service" kind="services" scope={scope} choice={service} onChange={chooseService} disabled={busy} />
      <div className="flex items-center gap-2">
        <input type="checkbox" id={modeId} checked={manual} disabled={busy} onChange={(event) => select({ manual: event.target.checked })} />
        <Label htmlFor={modeId}>Book without a session</Label>
      </div>
      {manual ? (
        <div className="space-y-2">
          <Label htmlFor={dateId}>Start time (local)</Label>
          <Input id={dateId} type="datetime-local" value={start} disabled={busy} onChange={(event) => setChoices({ ...choices, start: event.target.value })} />
          {service && <p className="text-sm text-muted-foreground">Duration {service.default_duration_minutes} min</p>}
        </div>
      ) : (
        <div className="space-y-2">
          <Label htmlFor={dateId}>Date (UTC)</Label>
          <Input id={dateId} type="date" min={today()} value={date} disabled={busy} onChange={(event) => select({ date: event.target.value })} />
          <TriageChoiceSelect label="Session time (UTC)" value={slot?.id ?? ''} onChange={(slotId) => select({ slotId })} disabled={busy}
            items={choicesForSlot.map((item) => ({ id: item.id, label: `${timeFormat.format(new Date(item.start))}–${timeFormat.format(new Date(item.end))} · ${item.session_name}${item.status === 'overbook_available' ? ' · Overbook' : ''}` }))} />
          {slots.isFetching && <p role="status">Loading appointment times…</p>}
          {slots.isError && <p role="alert">Appointment times could not be loaded. <Button type="button" variant="outline" size="sm" onClick={() => { select({}); slots.refetch(); }}>Retry</Button></p>}
          {readSlots && slots.isSuccess && !slots.isFetching && !choicesForSlot.length && <p>No available times on this date.</p>}
        </div>
      )}
      {needsReason && <div className="space-y-2"><Label htmlFor={reasonId}>{manual ? 'Manual booking reason' : 'Overbooking reason'}</Label><Textarea id={reasonId} maxLength={1000} disabled={busy} value={reason} onChange={(event) => setChoices({ ...choices, reason: event.target.value })} /></div>}
      {state.type === 'changed' && <Alert variant="destructive"><AlertDescription>The clinic, service, or booking changed. Review the current choices before submitting again.</AlertDescription></Alert>}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={state.type === 'saving'} onClick={close}>Cancel</Button>
        <Button type="submit" disabled={!body || busy}>{busy ? 'Checking booking…' : 'Book and link appointment'}</Button>
      </DialogFooter>
    </form>
  );
}
