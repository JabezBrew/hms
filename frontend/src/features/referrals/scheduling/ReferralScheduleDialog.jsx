import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { appointmentKeys } from '@/features/appointments/hooks/useAppointmentQueries';
import { serviceName } from '@/features/appointments/services/presentation';
import { serviceApi } from '@/features/appointments/services/api';
import { referralKeys } from '@/hooks/useReferralQueries';
import { v2Api } from '@/lib/api/v2/client';
import { getWriteUncertaintySnapshot, subscribeWriteUncertainty } from '@/lib/api/v2/writeUncertainty';
import { hashQueryValue } from '@/shared/lib/privateQueryKey';
import { keyWith } from '@/shared/lib/queryKeys';
import { validId } from '../consultations/model';
import { bookableSlots, canScheduleReferral, fetchReferralSlots, reviewedBooking, scheduleReviewedReferral } from './booking';
import { ReferralScheduleRecovery } from './ReferralScheduleRecovery';

const timeFormat = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' });
const today = () => new Date().toISOString().slice(0, 10);
const current = query => !query.isFetching && !query.isError ? query.data : undefined;
const slotLabel = slot => `${timeFormat.format(new Date(slot.start))}–${timeFormat.format(new Date(slot.end))} · ${slot.session_name}${slot.status === 'overbook_available' ? ' · Overbook' : ''}`;
const initialChoice = { clinicId: '', serviceId: '', date: '', slotId: '', reason: '' };

function BookingSelect({ id, label, value, disabled, onChange, options }) {
  return <div className="min-w-0 space-y-1.5">
    <Label htmlFor={id}>{label}</Label>
    <Select value={value} disabled={disabled} onValueChange={onChange}>
      <SelectTrigger id={id} className="w-full"><SelectValue placeholder={`Select ${label.toLowerCase()}`} /></SelectTrigger>
      <SelectContent>
        {options.map(option => <SelectItem key={option.id} value={option.id}>{option.label}</SelectItem>)}
      </SelectContent>
    </Select>
  </div>;
}

function useBookingQueries(target, scope, { clinicId, serviceId, date }, canLookUp) {
  const key = (...parts) => keyWith('referrals', 'booking', scope, ...parts);
  const options = { retry: false, staleTime: 0, gcTime: 0, refetchOnMount: 'always' };
  const referral = useQuery({ ...options, queryKey: key('referral', hashQueryValue(target.id)), queryFn: ({ signal }) => v2Api.getReferralById({ id: target.id }, { signal }).then(response => response.data) });
  const clinics = useQuery({ ...options, queryKey: key('clinics'), enabled: canLookUp, queryFn: ({ signal }) => v2Api.getClinics({ query: { limit: 100 }, signal }).then(response => response.data) });
  const services = useQuery({ ...options, queryKey: key('services'), enabled: canLookUp, queryFn: ({ signal }) => v2Api.getSchedulingServices({ query: { limit: 100 }, signal }).then(response => response.data) });
  const slots = useQuery({ ...options, queryKey: key('slots', hashQueryValue(JSON.stringify([clinicId, serviceId, date]))),
    enabled: canLookUp && Boolean(clinicId && serviceId && date && date >= today()),
    queryFn: ({ signal }) => fetchReferralSlots(clinicId, serviceId, date, signal),
  });
  return { referral, clinics, services, slots };
}

export default function ReferralScheduleDialog({ target, access, onClose }) {
  const client = useQueryClient();
  const [choice, setChoice] = useState(initialChoice);
  const [submission, setSubmission] = useState('idle');
  const [frozen, setFrozen] = useState(null);
  const inFlight = useRef(null);
  const barrier = useSyncExternalStore(subscribeWriteUncertainty, getWriteUncertaintySnapshot, getWriteUncertaintySnapshot);
  const { clinicId, serviceId, date, slotId, reason } = choice;
  const blocked = barrier.unavailable || barrier.entries.length > 0;
  const { referral, clinics, services, slots } = useBookingQueries(target, access.scope, choice, access.canWrite && !blocked);
  const record = current(referral);
  const confirmed = canScheduleReferral(record, target);
  const saving = submission === 'saving';
  const busy = saving || submission === 'checking';
  const unknown = submission === 'unknown';
  const refused = submission === 'denied';
  const currentStatus = (unknown || blocked) && record?.id === target.id && record.patient_id === target.patientId && typeof record.status === 'string' ? record.status : null;
  const clinicChoices = (current(clinics) || []).filter(clinic => clinic.is_active);
  const serviceChoices = (current(services) || []).filter(service => service.is_active);
  const slotChoices = bookableSlots(current(slots), clinicId, date);
  const selectedClinic = clinicChoices.find(clinic => clinic.id === clinicId);
  const selectedService = serviceChoices.find(service => service.id === serviceId);
  const slot = slotChoices.find(choice => choice.id === slotId);
  const ready = access.canWrite && confirmed && !busy && !blocked && !unknown && !refused && slot && selectedClinic && selectedService
    && (slot.status !== 'overbook_available' || (reason.trim().length > 0 && Array.from(reason.trim()).length <= 1000));

  useLayoutEffect(() => () => inFlight.current?.controller.abort(), []);

  const choose = patch => { setChoice({ ...choice, slotId: '', reason: '', ...patch }); setSubmission('idle'); };
  const close = () => {
    if (inFlight.current?.dispatched) return;
    inFlight.current?.controller.abort();
    onClose();
  };

  const invalidateAndClose = () => {
    // The closing dialog already rechecked availability just before saving.
    void client.invalidateQueries({ queryKey: referralKeys.all, predicate: query => query.queryKey[1] !== 'booking' });
    void client.invalidateQueries({ queryKey: appointmentKeys.lists() });
    void client.invalidateQueries({ queryKey: ['appointments', 'availableSlots'] });
    onClose();
  };

  async function dispatch(command, attempt) {
    attempt.dispatched = true;
    setFrozen(command);
    setSubmission('saving');
    await scheduleReviewedReferral(target, access.principal.id, command, attempt.controller.signal);
    if (attempt.controller.signal.aborted) return;
    toast.success('Referral appointment scheduled');
    invalidateAndClose();
  }

  async function submit(event) {
    event.preventDefault();
    if (!ready || inFlight.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    const attempt = { controller, dispatched: false };
    inFlight.current = attempt;
    setSubmission('checking');
    const expected = reviewedBooking(slot, serviceId, reason);
    try {
      const [freshReferral, freshService, freshClinic, freshSlots] = await Promise.all([
        v2Api.getReferralById({ id: target.id }, { signal }), serviceApi.get(serviceId, { signal }),
        v2Api.getClinicById({ id: clinicId }, { signal }), fetchReferralSlots(clinicId, serviceId, date, signal),
      ]);
      if (signal.aborted) return;
      const sameSlot = bookableSlots(freshSlots, clinicId, date).find(candidate => candidate.id === slotId);
      if (!canScheduleReferral(freshReferral.data, target) || freshReferral.data.updated_at !== record.updated_at
          || !freshService.is_active || serviceName(freshService) !== serviceName(selectedService)
          || freshClinic.data.id !== clinicId || !freshClinic.data.is_active || freshClinic.data.name !== selectedClinic.name
          || !sameSlot || sameSlot.session_name !== slot.session_name
          || JSON.stringify(reviewedBooking(sameSlot, serviceId, reason)) !== JSON.stringify(expected)) {
        setSubmission('changed');
        setChoice({ ...choice, slotId: '', reason: '' });
        void Promise.all([referral.refetch(), clinics.refetch(), services.refetch(), slots.refetch()]);
        return;
      }
      await dispatch({ ...expected, client_request_id: crypto.randomUUID(), expected_referral_updated_at: record.updated_at }, attempt);
    } catch (error) {
      if (signal.aborted) return;
      if (error?.status === 403) setSubmission('denied');
      else if (attempt.dispatched && (!error?.status || error.status >= 500 || error.data?.error?.code?.endsWith('_unconfirmed'))) setSubmission('unknown');
      else { setFrozen(null); setSubmission('failed'); setChoice({ ...choice, slotId: '', reason: '' }); }
    } finally {
      inFlight.current = null;
    }
  }

  async function replay() {
    if (!access.canWrite || !frozen || inFlight.current) return;
    const attempt = { controller: new AbortController(), dispatched: false };
    inFlight.current = attempt;
    try { await dispatch(frozen, attempt); }
    catch { if (!attempt.controller.signal.aborted) setSubmission('unknown'); }
    finally { inFlight.current = null; }
  }

  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto" onEscapeKeyDown={event => { if (inFlight.current?.dispatched) event.preventDefault(); }} onInteractOutside={event => { if (inFlight.current?.dispatched) event.preventDefault(); }} onCloseAutoFocus={event => {
      if (target.trigger?.isConnected) { event.preventDefault(); target.trigger.focus(); }
    }}>
      <DialogHeader>
        <DialogTitle>Schedule referral appointment</DialogTitle>
        <DialogDescription>Choose a clinic, service and available session for this referral.</DialogDescription>
      </DialogHeader>
      <form onSubmit={submit} className="space-y-4">
        {unknown ? <p role="alert">The booking may already be saved. Check the original booking before scheduling again.</p>
          : refused ? <p role="alert">Current access to schedule this referral could not be confirmed.</p>
          : blocked ? <p role="alert">Review the earlier workflow change before scheduling this referral.</p>
          : referral.isFetching ? <p role="status">Confirming the referral…</p>
          : !confirmed || !access.canWrite ? <p role="alert">This referral is unavailable for scheduling.</p>
          : <>
            <p className="break-words text-sm font-medium">{record.patient_display_name} · {record.to_service}</p>
            <BookingSelect id="referral-booking-clinic" label="Clinic" value={clinicId} disabled={busy} onChange={clinicId => choose({ clinicId })} options={clinicChoices.map(clinic => ({ id: clinic.id, label: clinic.name }))} />
            <BookingSelect id="referral-booking-service" label="Service" value={serviceId} disabled={busy} onChange={serviceId => choose({ serviceId })} options={serviceChoices.map(service => ({ id: service.id, label: serviceName(service) }))} />
            <div className="space-y-1.5"><Label htmlFor="referral-booking-date">Date (UTC)</Label><Input id="referral-booking-date" type="date" min={today()} disabled={busy} value={date} onChange={event => choose({ date: event.target.value })} /></div>
            <BookingSelect id="referral-booking-slot" label="Session time (UTC)" value={slotId} disabled={busy || !slotChoices.length} onChange={slotId => choose({ slotId })} options={slotChoices.map(slot => ({ id: slot.id, label: slotLabel(slot) }))} />
            {slot?.status === 'overbook_available' && <div className="space-y-1.5"><Label htmlFor="referral-overbook-reason">Overbooking reason</Label><Textarea id="referral-overbook-reason" maxLength={1000} disabled={busy} value={reason} onChange={event => setChoice({ ...choice, reason: event.target.value })} /></div>}
            {clinics.isError || services.isError || slots.isError ? <p role="alert">Current booking choices could not be loaded.</p>
              : clinics.isFetching || services.isFetching || slots.isFetching ? <p role="status">Loading booking choices…</p>
              : clinicId && serviceId && date && !slotChoices.length ? <p role="status">No available sessions for this date.</p> : null}
            {submission === 'changed' && <p role="alert">The referral or session changed. Choose a current session to continue.</p>}
            {submission === 'failed' && <p role="alert">The booking could not be scheduled. Review the referral and availability before trying again.</p>}
          </>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={close}>{unknown || blocked || refused ? 'Close' : 'Cancel'}</Button>
          {(unknown || blocked) && <Button type="button" variant="outline" disabled={referral.isFetching} onClick={() => { void referral.refetch(); }}>Refresh referral status</Button>}
          {access.canWrite && !unknown && !blocked && !refused && <Button type="submit" disabled={!ready}>{saving ? 'Scheduling…' : busy ? 'Checking availability…' : 'Schedule and link appointment'}</Button>}
        </DialogFooter>
        {currentStatus && <p role="status" className="text-sm">Current referral status: {currentStatus.replaceAll('_', ' ')}.</p>}
        {currentStatus === 'scheduled' && validId(record.scheduled_appointment_id) && (
          <Button variant="link" asChild><Link to={`/appointments/${record.scheduled_appointment_id}`}>Open linked appointment</Link></Button>
        )}
        {(unknown || blocked) && !refused && <ReferralScheduleRecovery {...{ target, access, frozen, busy }} onReplay={replay} onResolved={invalidateAndClose} />}
      </form>
    </DialogContent>
  </Dialog>;
}
