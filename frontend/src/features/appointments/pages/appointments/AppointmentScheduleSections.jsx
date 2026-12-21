import CircleOff from 'lucide-react/dist/esm/icons/circle-off.js';

import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DatePicker } from '@/components/ui/date-picker';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { TimePicker } from '@/components/ui/time-picker';
import { PageState } from '@/shared/components/page/PageState';
import { ScheduleSessionForm } from '../../components/ScheduleSessionForm';

import {
  dateFromIso,
  EMPTY_SELECT_VALUE,
  formatDateTime,
  isoDateFromDate,
  sessionStatus,
  statusClass,
} from './appointmentsPageUtils';

export function SessionRows({ sessions, clinics = [], overlaps, emptyTitle, targetClinicId = '' }) {
  if (!sessions?.length) {
    return (
      <PageState
        variant="empty"
        title={emptyTitle}
        description="Create a session or widen the selected filters."
        fullHeight={false}
        className="min-h-0 rounded-md border border-dashed border-border bg-card/40 py-10"
      />
    );
  }

  const clinicNames = new Map(clinics.map(({ id, name }) => [id, name]));
  return (
    <div className="@container/sessions divide-y divide-border rounded-xl border border-border bg-card">
      {sessions.map((session) => {
        const status = sessionStatus(session);
        const isTargetClinic = Boolean(targetClinicId) && session.clinic_id === targetClinicId;
        return (
          <div
            key={session.id}
            data-omni-target={isTargetClinic ? 'true' : undefined}
            className={cn(
              "grid min-w-0 gap-3 px-4 py-3 @min-[40rem]/sessions:grid-cols-[minmax(0,1fr)_18rem] @min-[40rem]/sessions:items-center",
              isTargetClinic && "bg-primary/5 ring-1 ring-inset ring-primary/30",
            )}
          >
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="wrap-anywhere text-base font-semibold text-foreground">{session.name}</h3>
                <Badge className={cn('text-xs capitalize', statusClass(status))}>
                  {status}
                </Badge>
              </div>
              <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
                <span className="tabular-nums text-foreground">{formatDateTime(session.starts_at, session.ends_at)}</span>
                {clinicNames.has(session.clinic_id) && <span className="wrap-anywhere">{clinicNames.get(session.clinic_id)}</span>}
                <span>{session.mode === 'fixed_slot' ? `${session.slot_minutes || 30} min slots` : 'Capacity block'}</span>
              </p>
              {overlaps?.has(session.id) && (
                <p className="text-sm text-muted-foreground">Overlaps another session in this clinic</p>
              )}
            </div>
            <div className="grid grid-cols-[1fr_1fr_1.35fr] gap-2 text-sm text-muted-foreground @min-[40rem]/sessions:text-right [&_b]:font-mono">
              <span>
                <b className="block text-base text-foreground">{session.capacity}</b>
                {session.mode === 'fixed_slot' ? 'per slot' : 'capacity'}
              </span>
              <span>
                <b className="block text-base text-foreground">{session.booked_count || 0}</b>
                booked
              </span>
              <span>
                <b className="block text-base text-foreground">{session.remaining_capacity || 0}</b>
                left in session
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function ExceptionRows({ exceptions, sessionsById }) {
  if (!exceptions?.length) {
    return (
      <PageState
        variant="empty"
        title="No exceptions for this day"
        description="Blocked time and unavailable sessions will appear here."
        fullHeight={false}
        className="min-h-0 rounded-md border border-dashed border-border bg-card/40 py-10"
      />
    );
  }

  return (
    <div className="@container/exceptions divide-y divide-border rounded-xl border border-border bg-card">
      {exceptions.map((exception) => {
        const session = sessionsById.get(exception.session_id);
        return (
          <div key={exception.id} className="grid gap-1 px-4 py-3 wrap-anywhere @min-[35rem]/exceptions:grid-cols-2 @min-[35rem]/exceptions:items-center">
            <div>
              <h3 className="text-base font-semibold text-foreground">
                {session?.name || (exception.session_id ? 'Unavailable session' : 'Practitioner unavailable')}
              </h3>
              <p className="mt-1 text-sm text-muted-foreground">
                {formatDateTime(exception.starts_at, exception.ends_at)}
              </p>
            </div>
            <p className="text-sm text-foreground @min-[35rem]/exceptions:text-right">
              {exception.reason}
            </p>
          </div>
        );
      })}
    </div>
  );
}

export function SessionForm({ createSession, ...props }) {
  return <ScheduleSessionForm {...props} isPending={createSession.isPending} />;
}

export function WaitlistRows({ entries, isLoading, onPromote, targetEntryId, emptyTitle = 'No active waitlist entries' }) {
  if (isLoading) {
    return (
      <PageState
        variant="loading"
        fullHeight={false}
        className="min-h-0 rounded-md border border-border"
      />
    );
  }

  if (!entries.length) {
    return (
      <PageState
        variant="empty"
        title={emptyTitle}
        fullHeight={false}
        className="min-h-0 rounded-md border border-dashed border-border bg-card/40 py-10"
      />
    );
  }

  return (
    <div className="divide-y divide-border rounded-md border border-border bg-card">
      {entries.map((entry) => {
        const isTargetEntry = Boolean(targetEntryId) && String(entry.id) === String(targetEntryId);
        return (
          <div
            key={entry.id}
            data-omni-target={isTargetEntry ? 'true' : undefined}
            className={cn(
              'grid min-w-0 gap-2 p-3 @md:grid-cols-[minmax(0,1fr)_auto] @md:items-center',
              isTargetEntry && 'bg-primary/5 ring-1 ring-inset ring-primary/30',
            )}
          >
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-baseline gap-2">
                <h3 className="text-sm font-semibold text-foreground">
                  {entry.patient_name || 'Unknown patient'}
                </h3>
                <span className="font-mono text-xs text-muted-foreground">{entry.patient_mrn || 'No MRN'}</span>
                <Badge className="badge-chronicle-amber font-mono text-[11px]">
                  {entry.priority}
                </Badge>
                <Badge variant="outline" className="font-mono text-[11px]">
                  {entry.status}
                </Badge>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                {entry.service || 'Service unspecified'}
              </p>
            </div>
            {onPromote && <Button variant="outline" size="sm" onClick={() => onPromote(entry)}>
              Promote
            </Button>}
          </div>
        );
      })}
    </div>
  );
}

export function ExceptionForm({
  form,
  sessions,
  createException,
  onField,
  onSubmit,
}) {
  return (
    <form onSubmit={onSubmit} aria-label="Block session time" className="@container/exception min-w-0 rounded-xl border border-border bg-card p-4">
      <div className="grid grid-cols-1 items-end gap-3 @min-[23rem]/exception:grid-cols-2 @min-[51rem]/exception:grid-cols-5 [&>div]:min-w-0 [&>div]:space-y-1.5">
        <div className="@min-[51rem]/exception:col-span-2">
          <Label htmlFor="exception-session">Session</Label>
          <Select
            value={form.session_id || EMPTY_SELECT_VALUE}
            onValueChange={(value) => onField('session_id', value === EMPTY_SELECT_VALUE ? '' : value)}
          >
            <SelectTrigger id="exception-session" className="w-full [&_[data-slot=select-value]]:truncate">
              <SelectValue placeholder="Select session" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={EMPTY_SELECT_VALUE}>Select session</SelectItem>
              {sessions.map((session) => (
                <SelectItem key={session.id} value={session.id}>
                  {session.name} · {formatDateTime(session.starts_at)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor="exception-date">Date</Label>
          <DatePicker
            id="exception-date"
            date={dateFromIso(form.date)}
            setDate={(date) => onField('date', isoDateFromDate(date))}
            closeOnSelect
            placeholder="Select date"
          />
        </div>
        <div>
          <Label htmlFor="exception-start">Start</Label>
          <TimePicker
            id="exception-start"
            value={form.start_time}
            onChange={(value) => onField('start_time', value)}
          />
        </div>
        <div>
          <Label htmlFor="exception-end">End</Label>
          <TimePicker
            id="exception-end"
            value={form.end_time}
            onChange={(value) => onField('end_time', value)}
          />
        </div>
        <div className="@min-[51rem]/exception:col-span-4">
          <Label htmlFor="exception-reason">Reason</Label>
          <Input
            id="exception-reason"
            value={form.reason}
            onChange={(event) => onField('reason', event.target.value)}
            placeholder="e.g. Room unavailable"
            required
          />
        </div>
        <div className="flex items-end justify-end">
          <Button type="submit" disabled={createException.isPending} className="w-full gap-2">
            <CircleOff className="size-4" />
            Block Time
          </Button>
        </div>
      </div>
    </form>
  );
}
