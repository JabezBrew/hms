import ArrowLeft from 'lucide-react/dist/esm/icons/arrow-left.js';
import Calendar from 'lucide-react/dist/esm/icons/calendar.js';
import CheckCircle from 'lucide-react/dist/esm/icons/circle-check-big.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import Edit from 'lucide-react/dist/esm/icons/square-pen.js';
import Stethoscope from 'lucide-react/dist/esm/icons/stethoscope.js';
import Trash2 from 'lucide-react/dist/esm/icons/trash-2.js';
import XCircle from 'lucide-react/dist/esm/icons/circle-x.js';
import format from 'date-fns/format';
import isSameDay from 'date-fns/isSameDay';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import {
  appointmentStatusConfig,
  getAppointmentDuration,
  getAppointmentType,
} from './appointmentDetailUtils';

function LegacyStatusDialog({ appointment, onStatusUpdate, updateStatusMutation }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="text-sm"
          disabled={updateStatusMutation.isPending}
        >
          Change Status
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="font-display text-xl">Update Appointment Status</DialogTitle>
          <DialogDescription className="text-sm">
            Select a new status for this appointment.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-3 py-4">
          {Object.entries(appointmentStatusConfig).map(([key, config]) => (
            <Button
              key={key}
              variant="outline"
              className={cn(
                "justify-start text-sm",
                appointment.status === key && "ring-2 ring-primary"
              )}
              onClick={() => onStatusUpdate(key)}
              disabled={appointment.status === key || updateStatusMutation.isPending}
            >
              <span className={cn("size-2 rounded-full mr-2", config.dot)} />
              {config.label}
            </Button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function RustV2CancelDialog({
  appointment,
  patient,
  startDate,
  cancellationReason,
  cancelAppointmentMutation,
  onCancelAppointment,
  setCancellationReason,
  updateStatusMutation,
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="text-sm text-destructive hover:text-destructive hover:bg-destructive/10"
          disabled={updateStatusMutation.isPending || cancelAppointmentMutation.isPending}
        >
          <XCircle className="size-4" />
          Cancel Appointment
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="font-display text-xl">Cancel Appointment</AlertDialogTitle>
          <AlertDialogDescription className="text-sm">
            <span className="mb-2 block font-medium text-foreground [overflow-wrap:anywhere]">
              {patient.name}{appointment.patient_mrn && ` · ${appointment.patient_mrn}`}
              <span className="block">
                {getAppointmentType(appointment)}{startDate && ` · ${format(startDate, 'MMM d, yyyy h:mm a')}`}
              </span>
            </span>
            This will cancel the appointment without deleting its schedule record.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-2">
          <Label htmlFor="appointment-cancellation-reason" className="text-sm">
            Cancellation reason
          </Label>
          <Textarea
            id="appointment-cancellation-reason"
            value={cancellationReason}
            onChange={(event) => setCancellationReason(event.target.value)}
            placeholder="Document why this appointment is being cancelled."
            className="min-h-24 text-sm"
          />
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel className="text-sm">Keep Appointment</AlertDialogCancel>
          <AlertDialogAction
            onClick={onCancelAppointment}
            className="text-sm bg-destructive hover:bg-destructive/90"
            disabled={cancelAppointmentMutation.isPending || !cancellationReason.trim()}
          >
            Confirm Cancellation
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function LegacyDeleteDialog({ deleteMutation, onDelete, patient, startDate }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="text-sm text-destructive hover:text-destructive hover:bg-destructive/10"
          disabled={deleteMutation.isPending}
        >
          <Trash2 className="size-4" />
          Delete
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="font-display text-xl">Delete Appointment</AlertDialogTitle>
          <AlertDialogDescription className="text-sm">
            This action cannot be undone. This will permanently delete the appointment
            for {patient.name} on {startDate ? format(startDate, 'MMMM d, yyyy') : 'N/A'}.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="text-sm">Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={onDelete}
            className="text-sm bg-destructive hover:bg-destructive/90"
          >
            {deleteMutation.isPending ? 'Deleting...' : 'Delete Appointment'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function AppointmentDetailActions({
  actionState,
  appointment,
  cancellationReason,
  cancelAppointmentMutation,
  deleteMutation,
  onCancelAppointment,
  onDelete,
  onEdit,
  onStatusUpdate,
  patient,
  setCancellationReason,
  startDate,
  updateStatusMutation,
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {!actionState.rustV2Mode ? (
        <LegacyStatusDialog
          appointment={appointment}
          onStatusUpdate={onStatusUpdate}
          updateStatusMutation={updateStatusMutation}
        />
      ) : null}

      {actionState.canCheckInInRustV2 ? (
        <Button
          size="sm"
          onClick={() => onStatusUpdate('arrived')}
          disabled={updateStatusMutation.isPending}
        >
          <CheckCircle className="size-4" />
          Check In
        </Button>
      ) : null}

      {actionState.canCancelInRustV2 ? (
        <RustV2CancelDialog
          appointment={appointment}
          patient={patient}
          startDate={startDate}
          cancellationReason={cancellationReason}
          cancelAppointmentMutation={cancelAppointmentMutation}
          onCancelAppointment={onCancelAppointment}
          setCancellationReason={setCancellationReason}
          updateStatusMutation={updateStatusMutation}
        />
      ) : null}

      {actionState.canEditInRustV2 ? (
        <Button
          variant="outline"
          size="sm"
          className="text-sm"
          aria-expanded={actionState.rustV2Mode ? actionState.editing : undefined}
          aria-haspopup={actionState.rustV2Mode ? 'dialog' : undefined}
          onClick={onEdit}
        >
          <Edit className="size-4" />
          Edit
        </Button>
      ) : null}

      {!actionState.rustV2Mode ? (
        <LegacyDeleteDialog
          deleteMutation={deleteMutation}
          onDelete={onDelete}
          patient={patient}
          startDate={startDate}
        />
      ) : null}
    </div>
  );
}

export function AppointmentDetailHeader({
  patientPath,
  actionState,
  appointment,
  cancellationReason,
  cancelAppointmentMutation,
  deleteMutation,
  onBack,
  onNavigate,
  onCancelAppointment,
  onDelete,
  onEdit,
  onStatusUpdate,
  patient,
  practitioner,
  setCancellationReason,
  timeRange,
  updateStatusMutation,
}) {
  const { endDate, startDate } = timeRange;
  const status = appointmentStatusConfig[appointment.status] ?? {
    badge: 'bg-muted text-muted-foreground border-border',
    dot: 'bg-muted-foreground',
    label: appointment.status || 'Unknown status',
  };
  const endFormat = startDate && endDate && isSameDay(startDate, endDate) ? 'h:mm a' : 'MMM d, yyyy h:mm a';

  return (
    <>
      <Button
        variant="ghost"
        onClick={onBack}
        className="text-sm text-muted-foreground hover:text-foreground -ml-2"
      >
        <ArrowLeft className="size-4" />
        Back to Appointments
      </Button>

      <header className="rounded-lg border border-border bg-card p-4">
        <div className="flex flex-col gap-3 @3xl:flex-row @3xl:items-start @3xl:justify-between">
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <span className={cn(
                "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-mono uppercase tracking-wider border",
                status.badge
              )}>
                <span className={cn("size-1.5 rounded-full", status.dot)} />
                {status.label}
              </span>
              <span className="text-sm font-medium text-foreground">
                {getAppointmentType(appointment)}
              </span>
            </div>

            <h1 className="font-display text-2xl @lg:text-3xl text-foreground tracking-tight">
              {patient.name}
            </h1>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              {appointment.patient_mrn && <p className="font-mono text-muted-foreground">MRN {appointment.patient_mrn}</p>}
              {patientPath && (
                <Button type="button" variant="link" className="h-auto p-0" onClick={() => onNavigate(patientPath)}>
                  {patientPath.endsWith('/profile') ? 'View Profile' : 'Open patient'}
                </Button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
              <span className="flex items-center gap-1.5 text-sm">
                <Calendar className="size-3.5" />
                {startDate ? format(startDate, 'EEEE, MMMM d, yyyy') : 'N/A'}
              </span>
              <span className="flex items-center gap-1.5 text-sm">
                <Clock className="size-3.5" />
                {startDate ? format(startDate, 'h:mm a') : 'N/A'} - {endDate ? format(endDate, endFormat) : 'N/A'}
              </span>
              <span className="text-sm">
                <span className="text-foreground">{getAppointmentDuration(startDate, endDate)} reserved</span>
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <Stethoscope className="size-4" />
              <span>
                {practitioner.name === 'Assigned at check-in' ? 'Practitioner · ' : 'with '}
                <span className="text-foreground">{practitioner.name}</span>
              </span>
              {practitioner.id && (
                <Button type="button" variant="link" className="h-auto p-0" onClick={() => onNavigate(`/practitioners/${practitioner.id}`)}>
                  View practitioner profile
                </Button>
              )}
            </div>
          </div>

          <AppointmentDetailActions
            actionState={actionState}
            appointment={appointment}
            cancellationReason={cancellationReason}
            cancelAppointmentMutation={cancelAppointmentMutation}
            deleteMutation={deleteMutation}
            onCancelAppointment={onCancelAppointment}
            onDelete={onDelete}
            onEdit={onEdit}
            onStatusUpdate={onStatusUpdate}
            patient={patient}
            setCancellationReason={setCancellationReason}
            startDate={startDate}
            updateStatusMutation={updateStatusMutation}
          />
        </div>
      </header>
    </>
  );
}
