import { useMemo } from 'react';

import { isScheduled } from '../appointmentStatus';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import VirtualizedTable from '@/components/ui/VirtualizedTable';

import {
  formatAppointmentDateTime,
  getPatientName,
  getPractitionerName,
  getStatusConfig,
} from './appointmentListUtils';

export function AppointmentListTable({
  rustV2Mode,
  appointments,
  canOpenContext,
  onOpenPatientContext,
  onViewAppointment,
  onReschedule,
  editorOpen,
}) {
  const appointmentColumns = useMemo(() => ([
    {
      key: 'patient',
      header: 'Patient',
      width: '196px',
      render: (appointment) => (
        <div className="min-w-0">
          <p className="[overflow-wrap:anywhere] font-medium text-foreground">{getPatientName(appointment)}</p>
          <p className="[overflow-wrap:anywhere] font-mono text-xs text-muted-foreground">
            {appointment.patient_identifier || appointment.patient_mrn || 'No MRN'}
          </p>
        </div>
      ),
    },
    {
      key: 'scheduled',
      header: 'Scheduled',
      width: '148px',
      render: (appointment) => (
        <span className="tabular-nums text-sm text-foreground">
          {formatAppointmentDateTime(appointment.start || appointment.start_time)}
        </span>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      width: '112px',
      render: (appointment) => {
        const statusConfig = getStatusConfig(appointment.status);
        return (
          <Badge variant="outline" className={cn('text-xs', statusConfig.className)}>
            {statusConfig.label}
          </Badge>
        );
      },
    },
    {
      key: 'practitioner',
      header: 'Practitioner',
      width: '168px',
      render: (appointment) => (
        <div className="min-w-0">
          <p className="[overflow-wrap:anywhere] text-sm text-foreground">{getPractitionerName(appointment)}</p>
          <p className="truncate text-xs text-muted-foreground">
            {appointment.service_category?.[0]?.coding?.[0]?.display || appointment.specialty?.[0]?.coding?.[0]?.display}
          </p>
        </div>
      ),
    },
    {
      key: 'type',
      header: 'Appointment',
      width: '168px',
      render: (appointment) => (
        <div className="min-w-0">
          <p className="[overflow-wrap:anywhere] text-sm text-foreground">
            {appointment.appointment_type_name ||
              appointment.appointment_type_details?.name ||
              appointment.appointmentType?.coding?.[0]?.display ||
              'General'}
          </p>
          {!rustV2Mode && (
            <p className="truncate text-xs text-muted-foreground">
              {appointment.comment || appointment.reason_code?.[0]?.text}
            </p>
          )}
        </div>
      ),
    },
    {
      key: 'actions',
      header: '',
      width: (canOpenContext ? 152 : 80) + (onReschedule ? 102 : 0) + 'px',
      render: (appointment) => (
        <div className="flex items-center justify-end gap-2">
          {onReschedule && isScheduled(appointment) && (
            <Button
              variant="outline"
              size="sm"
              className="h-8 px-2 text-xs"
              disabled={editorOpen}
              onClick={event => {
                event.stopPropagation();
                onReschedule(appointment.id);
              }}
            >
              Reschedule
            </Button>
          )}
          {canOpenContext && (!rustV2Mode || appointment.patient_id) && (
            <Button
              variant="ghost"
              size="sm"
              className="h-8 px-2 text-xs"
              onClick={(event) => {
                event.stopPropagation();
                onOpenPatientContext(appointment);
              }}
            >
              {rustV2Mode ? 'Profile' : 'Patient'}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="h-8 px-2 text-xs"
            onClick={(event) => {
              event.stopPropagation();
              onViewAppointment(appointment.id);
            }}
          >
            View
          </Button>
        </div>
      ),
    },
  ]), [canOpenContext, onOpenPatientContext, onViewAppointment, onReschedule, editorOpen, rustV2Mode]);

  return (
    <VirtualizedTable
      rows={appointments}
      rowKey={(appointment) => appointment.id}
      rowHeight={68}
      columns={appointmentColumns}
      onRowClick={(appointment) => onViewAppointment(appointment.id)}
      rowClassName="hover:bg-muted/30 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      stickyColumn={1}
      headerClassName="border-b border-border bg-muted/50"
    />
  );
}
