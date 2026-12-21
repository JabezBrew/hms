import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import format from 'date-fns/format';
import isSameDay from 'date-fns/isSameDay';
import parseISO from 'date-fns/parseISO';
import { toast } from 'sonner';

import { SlideOver } from '@/components/ui/SlideOver';
import { SlideOverColumn } from '@/components/ui/slideOverColumn';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { PageState } from '@/shared/components/page/PageState';
import { useCatalogRequestScope } from '@/shared/hooks/useStaticCatalogQuery';
import { appointmentsApi } from '../api';
import { appointmentKeys, useAppointment, useUpdateAppointment } from '../hooks/useAppointmentQueries';
import { seriesApi } from '../series/api';
import { isScheduled } from './appointmentStatus';

const safeDate = (value) => {
  if (!value) return null;
  try {
    const parsed = typeof value === 'string' ? parseISO(value) : new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  } catch {
    return null;
  }
};

const dateKey = (value) => {
  const date = safeDate(value) || new Date();
  return date.toISOString().slice(0, 10);
};

const addDaysKey = (value, days) => {
  const date = safeDate(value) || new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

const formatSlotLabel = (slot) => {
  const start = safeDate(slot?.start);
  const end = safeDate(slot?.end);
  if (!start || !end) return 'Unavailable slot';
  const endFormat = isSameDay(start, end) ? 'h:mm a' : 'EEE, MMM d, h:mm a';
  return `${format(start, 'EEE, MMM d, h:mm a')} - ${format(end, endFormat)}`;
};

const formatAppointmentTime = (value) => {
  const date = safeDate(value);
  return date ? format(date, 'EEEE, MMMM d, yyyy h:mm a') : 'Not scheduled';
};

// Match the server's half-open overlap rule. The final write also checks
// bookings outside this group and reservations made while the form was open.
async function groupConflicts(appointment, signal) {
  if (!appointment.series_id) return [];
  const series = await seriesApi.get(appointment.series_id, { signal });
  if (series.patient_id !== appointment.patient_id ||
      !series.appointments.some(member => member.id === appointment.id)) {
    throw new Error('The appointment group could not be confirmed.');
  }
  return series.appointments
    .filter(member => member.id !== appointment.id && ['scheduled', 'checked_in'].includes(member.status))
    .map(member => ({ start: Date.parse(member.starts_at), end: Date.parse(member.ends_at) }));
}

export function AppointmentReschedulePanel({ id, onClose, appointmentQuery }) {
  return appointmentQuery
    ? <ScopedPanel id={id} onClose={onClose} appointmentQuery={appointmentQuery} />
    : <LoadAppointment id={id} onClose={onClose} />;
}

function LoadAppointment({ id, onClose }) {
  const appointmentQuery = useAppointment(id);
  return <ScopedPanel id={id} onClose={onClose} appointmentQuery={appointmentQuery} />;
}

function ScopedPanel({ id, onClose, appointmentQuery }) {
  const scope = useCatalogRequestScope();
  return <RescheduleForm key={JSON.stringify([scope, id])} id={id} scope={scope} onClose={onClose} appointmentQuery={appointmentQuery} />;
}

function RescheduleForm({ id, scope, onClose, appointmentQuery }) {
  const column = useRef(null);
  const { data: appointment, isPending: loading, isError, refetch } = appointmentQuery;
  const [selectedSlotId, setSelectedSlotId] = useState(null);
  const { mutate, isPending: updating, isSuccess: saved } = useUpdateAppointment();
  const canReschedule = !isError && appointment?.id === id && Boolean(appointment?.patient_id) && isScheduled(appointment);
  const currentStart = appointment?.start_time || appointment?.start;
  const currentStartMs = safeDate(currentStart)?.getTime();
  const { clinic_id: clinicId, clinic_session_id: sessionId, appointment_type_id: serviceId,
    practitioner_user_id: practitionerId } = appointment ?? {};
  const {
    data: slots = [],
    refetch: refreshSlots,
    isFetching: slotsLoading,
    isError: slotsError,
  } = useQuery({
    queryKey: appointmentKeys.rescheduleSlots(scope, {
      id, currentStart, clinicId, sessionId, serviceId, practitionerId, series: appointment?.series_id,
    }),
    queryFn: async ({ signal }) => {
      const [data, conflicts] = await Promise.all([
        appointmentsApi.getAvailableSlots({
          start_date: dateKey(currentStart),
          end_date: addDaysKey(currentStart, 2),
          clinic_id: clinicId,
          service_id: serviceId,
          practitioner_id: practitionerId,
          signal,
        }),
        groupConflicts(appointment, signal),
      ]);
      const now = Date.now();
      return (Array.isArray(data) ? data : [])
        .filter((slot) => {
          const start = Date.parse(slot.start);
          const end = Date.parse(slot.end);
          return (!sessionId || slot.session_id === sessionId)
            && slot.status === 'free' && slot.capacity?.remaining > 0
            && start > now && end > start && start !== currentStartMs
            && !conflicts.some(other => other.start < end && start < other.end);
        })
        .slice(0, 12);
    },
    // Publishing the confirmed appointment changes currentStart before the
    // detail route takes over. Never fetch replacement slots for the new time
    // on the way out. An unsuccessful save re-enables fresh availability.
    enabled: Boolean(!updating && !saved && canReschedule && currentStart),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const selectedSlot = saved || slotsLoading || slotsError ? null : slots.find((slot) => slot.id === selectedSlotId);

  const handleSubmit = () => {
    if (!selectedSlot || !canReschedule || updating) return;
    if (Date.parse(selectedSlot.start) <= Date.now()) {
      setSelectedSlotId(null);
      void refreshSlots();
      toast.error('That time has passed. Choose another slot.');
      return;
    }
    mutate({ id, patientId: appointment.patient_id, data: { start_time: selectedSlot.start, end_time: selectedSlot.end } }, {
      onSuccess: () => {
        toast.success('Appointment updated successfully');
        onClose();
      },
      onError: (error) => {
        setSelectedSlotId(null);
        toast.error(error.message || 'Failed to update appointment');
      },
    });
  };

  return (
    <div ref={column} className="shrink-0 md:w-[23rem] xl:w-[28rem]">
      <SlideOverColumn.Provider value={column}>
        <SlideOver
          open
          portal
          widthKey="appointmentReschedule"
          title="Edit Appointment"
          onClose={() => { if (!updating) onClose(); }}
          className="md:w-[23rem] xl:w-[28rem]"
        >
          {loading ? <PageState variant="loading" title="Loading appointment" fullHeight={false} />
            : isError || appointment?.id !== id ? (
              <PageState variant="error" title="Unable to load appointment" action={() => refetch()} fullHeight={false} />
            ) : (
              <div className="space-y-6">
                <div className="border-b pb-4">
                  <div className="break-words text-base font-medium text-foreground">
                    {appointment.patient_name} {appointment.patient_mrn && <span>· {appointment.patient_mrn}</span>}
                  </div>
                  <div className="mt-1 text-sm text-muted-foreground">
                    Current appointment time
                  </div>
                  <div className="mt-1 text-lg font-medium tabular-nums text-foreground">
                    {formatAppointmentTime(appointment.start_time || appointment.start)}
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {sessionId ? 'Only future slots in the original clinic session are eligible.' : 'Choose a future start time.'}
                  </p>
                </div>

                {!canReschedule ? (
                  <div className="rounded-lg border border-border p-4 text-sm text-muted-foreground">
                    This appointment can no longer be rescheduled.
                  </div>
                ) : (
                  <div className="space-y-3">
                    <h2 className="font-display text-lg text-foreground">Available reschedule slots</h2>

                    {slotsLoading ? (
                      <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr))]">
                        {Array.from({ length: 6 }).map((_, index) => (
                          <Skeleton key={index} className="h-11 w-full" />
                        ))}
                      </div>
                    ) : !slotsError && slots.length > 0 ? (
                      <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr))]">
                        {slots.map((slot) => {
                          const active = selectedSlot?.id === slot.id;
                          return (
                            <Button
                              key={slot.id}
                              type="button"
                              variant={active ? 'default' : 'outline'}
                              className="h-auto justify-start whitespace-normal text-left text-sm"
                              aria-pressed={active}
                              onClick={() => setSelectedSlotId(slot.id)}
                              disabled={updating}
                            >
                              {formatSlotLabel(slot)}
                            </Button>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="rounded-lg border border-border p-4 text-sm text-muted-foreground">
                        {slotsError ? (
                          <div role="alert" className="flex flex-wrap items-center justify-between gap-2">
                            Could not confirm available times.
                            <Button type="button" variant="outline" size="sm" onClick={() => refreshSlots()}>
                              Refresh times
                            </Button>
                          </div>
                        ) : 'No reschedule slots are available for this appointment.'}
                      </div>
                    )}
                  </div>
                )}

                <div className="sticky bottom-0 flex flex-wrap justify-end gap-2 border-t bg-card py-3">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={onClose}
                    disabled={updating}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    onClick={handleSubmit}
                    disabled={updating || !selectedSlot || !canReschedule}
                  >
                    {updating ? 'Saving...' : 'Save Changes'}
                  </Button>
                </div>
              </div>
            )}
        </SlideOver>
      </SlideOverColumn.Provider>
    </div>
  );
}
