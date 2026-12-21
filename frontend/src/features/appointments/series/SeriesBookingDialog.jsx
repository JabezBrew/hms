import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useReadOnlyMode } from '@/contexts/ReadOnlyModeContext';
import { canWriteSeriesOnNetwork, hasFreshSeriesRead, useSeriesAutomation, useSeriesWrite } from './hooks';
import { buildSeriesPayload, formatSeriesTime, slotKey } from './model';
import { SeriesMembers } from './SeriesMembers';
import { SeriesRecurrenceFields } from './SeriesRecurrenceFields';
import { SeriesSlotPicker } from './SeriesSlotPicker';
import { SeriesScheduleReview } from './SeriesScheduleReview';
import { SeriesScheduleStatus } from './SeriesScheduleList';

function DraftMembers({ rows, onChange, readOnly }) {
  return <ol aria-label="Selected appointments" className="grid gap-3">{rows.map((row, index) => <li key={slotKey(row)} className="grid gap-3 rounded-xl border p-3 sm:grid-cols-[1fr_auto]">
    <div className="grid gap-2"><p className="text-sm font-medium">{index + 1}. {formatSeriesTime(row.start)}</p><p className="text-xs text-muted-foreground">{row.session_name} · Ends {formatSeriesTime(row.end)}</p>{row.requires_overbook && <div className="grid gap-2"><Label htmlFor={`series-overbook-${index}`}>Overbooking reason for appointment {index + 1}</Label><Input id={`series-overbook-${index}`} maxLength={1000} value={row.overbook_reason} disabled={readOnly} onChange={(event) => onChange(rows.map((line, i) => i === index ? { ...line, overbook_reason: event.target.value } : line))} /></div>}</div>
    {!readOnly && <Button type="button" variant="ghost" size="sm" aria-label={`Remove appointment ${index + 1}`} onClick={() => onChange(rows.filter((_, i) => i !== index))}>Remove</Button>}
  </li>)}</ol>;
}
export function SeriesBookingDialog({ open, onClose, context, canBook, scope }) {
  const [rows, setRows] = useState([]); const [review, setReview] = useState(false); const [validation, setValidation] = useState(null);
  const [defer, setDefer] = useState(false);
  const [scheduleDraft, setScheduleDraft] = useState({ executeAt: '', expiresAt: '', review: null });
  const requestId = useRef(null); const action = useSeriesWrite('create');
  const scheduled = useSeriesWrite('schedule');
  const network = useReadOnlyMode({ optional: true });
  const canWrite = canWriteSeriesOnNetwork(network);
  const automation = useSeriesAutomation(scope, open && (canBook || scheduled.unknown));
  const currentSetting = hasFreshSeriesRead(automation);
  const canSchedule = canWrite && canBook && currentSetting && automation.data.enabled;
  const canRetrySchedule = canWrite && currentSetting;
  const eligibleSlots = rows.every((row) => !row.requires_overbook && row.practitioner_user_id !== undefined);
  useLayoutEffect(() => { if (!canBook && !action.busy && !action.unknown && !action.saved) setReview(false); }, [canBook, action.busy, action.unknown, action.saved]);
  const frozen = action.busy || action.unknown || Boolean(action.saved);
  const change = (next) => { if (frozen) return; requestId.current = crypto.randomUUID(); setRows(next); setValidation(null); };
  const close = () => { if (!action.busy && !scheduled.busy) onClose(); };
  const payload = () => buildSeriesPayload(context, rows, requestId.current);
  const beginReview = () => { try { payload(); setValidation(null); setReview(true); } catch (error) { setValidation(error.message); } };
  const submit = async () => {
    if (!canWriteSeriesOnNetwork(network) || action.busy || action.saved || !review || (!canBook && !action.unknown)) return;
    if (action.unknown) { await action.submit(); return; }
    try { await action.submit(payload()); } catch (error) { setValidation(error.message); }
  };
  const submitSchedule = (plan) => {
    if (!canWriteSeriesOnNetwork(network)) return;
    if (scheduled.unknown && canRetrySchedule) return scheduled.submit();
    if (!scheduled.unknown && canSchedule && plan) return scheduled.submit(plan);
  };
  return <Dialog open={open} onOpenChange={(next) => { if (!next) close(); }}><DialogContent className="max-h-[90dvh] grid-cols-1 overflow-y-auto sm:max-w-[min(56rem,calc(100%-2rem))]">
    <DialogHeader className="text-left"><DialogTitle className="pr-6">{action.saved ? 'Appointments booked' : scheduled.saved ? 'Scheduled booking receipt' : 'Book several appointments'}</DialogTitle><DialogDescription className="[overflow-wrap:anywhere]">
      <span className="block font-medium text-foreground">{context.patientName}</span>
      {context.clinicName} · {context.serviceName}
      {!review && !defer && !action.saved && !scheduled.saved && <span className="mt-2 block">Choose 2 to 50 slots within 180 days. Review them together before booking.</span>}
    </DialogDescription></DialogHeader>
    {scheduled.saved ? <Alert role="status"><AlertTitle>Scheduled booking request recorded</AlertTitle><AlertDescription className="gap-2"><SeriesScheduleStatus plan={scheduled.saved} /><p>Use Scheduled bookings to check the latest status.</p></AlertDescription></Alert> : action.saved ? <><Alert role="status"><AlertTitle>{action.recovered ? 'Saved booking found' : 'Booking confirmed'}</AlertTitle><AlertDescription>{action.recovered ? 'The original booking request is saved. The appointments below show their current times and statuses, including any later changes.' : `The server confirmed this group of ${action.saved.occurrence_count} appointments. The statuses below reflect the saved group.`}</AlertDescription></Alert><SeriesMembers series={action.saved} /><Link className="text-sm font-medium text-primary underline" to={`/appointments/series/${action.saved.id}`}>Review this appointment group</Link></> : <>
      {!canBook && <Alert><AlertTitle>Service unavailable for new bookings</AlertTitle><AlertDescription>Choose and review an active service before making a new booking. An earlier unknown request can still be reconciled; existing appointments have not been cancelled.</AlertDescription></Alert>}
      {defer ? <SeriesScheduleReview context={context} rows={rows} action={scheduled} canSchedule={canSchedule} canRetry={canRetrySchedule} onSubmit={submitSchedule} draft={scheduleDraft} setDraft={setScheduleDraft} onBack={() => setDefer(false)} /> : <>
        {open && !review && canBook && <SeriesSlotPicker context={context} rows={rows} disabled={frozen} onAdd={(slot) => change([...rows, slot].sort((a, b) => Date.parse(a.start) - Date.parse(b.start)))} />}
        {open && !review && canBook && !frozen && rows.length === 1 && !rows[0].requires_overbook && <SeriesRecurrenceFields key={slotKey(rows[0])} context={context} anchor={rows[0]} onPreview={(slots) => { change(slots); setReview(true); }} />}
        <div className="flex items-center justify-between gap-3"><h3 className="text-sm font-medium">{review ? 'Review every appointment' : 'Selected appointments'} · {rows.length} / 50</h3>{review && <p className="text-xs text-muted-foreground">Times are shown in UTC</p>}</div>
        <DraftMembers rows={rows} readOnly={review || frozen} onChange={change} />
        {review && canWrite && <p className="text-sm text-muted-foreground">Confirm to book every slot together. A conflict on any date stops the booking.</p>}
      </>}
      {(validation || action.error) && <Alert variant="destructive"><AlertTitle>{action.unknown ? 'Booking status unknown' : 'Appointments not booked'}</AlertTitle><AlertDescription>{validation || action.error.message}</AlertDescription></Alert>}
      {action.unknown && <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={action.busy} onClick={() => action.recover(requestId.current)}>Check saved booking</Button>{canWrite && <Button type="button" disabled={action.busy} onClick={submit}>Retry same booking request</Button>}</div>}
    </>}
    <DialogFooter className="sticky -bottom-6 flex-wrap border-t bg-card pb-5 pt-3"><Button type="button" variant="outline" disabled={action.busy || scheduled.busy} onClick={close}>{action.saved || scheduled.saved ? 'Done' : 'Close booking'}</Button>{!defer && !action.saved && !action.unknown && (review ? <><Button type="button" variant="outline" disabled={action.busy} onClick={() => setReview(false)}>Change selection</Button>{canSchedule && eligibleSlots && <Button type="button" variant="outline" disabled={action.busy} onClick={() => { if (canWriteSeriesOnNetwork(network)) setDefer(true); }}>Schedule booking for later</Button>}{canWrite && <Button type="button" disabled={action.busy || !canBook} onClick={submit}>{action.busy ? 'Booking…' : 'Confirm all appointments'}</Button>}</> : <Button type="button" onClick={beginReview} disabled={!canBook || rows.length < 2 || action.busy}>Review appointments</Button>)}</DialogFooter>
  </DialogContent></Dialog>;
}
