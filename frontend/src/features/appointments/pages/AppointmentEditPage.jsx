import ArrowLeft from 'lucide-react/dist/esm/icons/arrow-left.js';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams, useNavigate } from 'react-router-dom';
import format from 'date-fns/format';
import isSameDay from 'date-fns/isSameDay';
import parseISO from 'date-fns/parseISO';
import { PageShell } from '@/shared/components/page/PageShell';
import { PageHeader } from '@/shared/components/page/PageHeader';
import { usePageMeta } from '@/shared/hooks/usePageMeta';
import AppointmentForm from '@/features/appointments/components/AppointmentForm';
import { Button } from '@/components/ui/button';

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from 'sonner';
import { appointmentsApi } from '@/features/appointments/api';
import { appointmentKeys, useAppointment, useUpdateAppointment } from '../hooks/useAppointmentQueries';
import { useCatalogRequestScope } from '@/shared/hooks/useStaticCatalogQuery';
import { seriesApi } from '../series/api';
import { AppointmentDetailErrorState } from '@/components/appointments/AppointmentDetailErrorState';
import { isRustV2ApiMode } from '@/lib/api/v2/runtime';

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

function legacyFormValues(data) {
  const participantId = type => data.participant?.find(person =>
    person.actor?.reference?.startsWith(type + '/'))?.actor.reference.split('/')[1] || '';
  return {
    patientId: participantId('Patient'),
    practitionerId: participantId('Practitioner'),
    appointmentTypeId: '',
    date: data.start,
    description: data.description || '',
    comment: data.comment || '',
  };
}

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

const AppointmentEditPage = () => {
  const { id } = useParams();
  const scope = useCatalogRequestScope();
  return <EditForm key={JSON.stringify([scope, id])} id={id} scope={scope} />;
};

function EditForm({ id, scope }) {
  const navigate = useNavigate();
  const rustV2Mode = isRustV2ApiMode();
  const { data: appointment, isPending: loading, isError } = useAppointment(id);
  const [selectedSlotId, setSelectedSlotId] = useState(null);
  const { mutate, isPending: updating, isSuccess: saved } = useUpdateAppointment();
  const canReschedule = !rustV2Mode
    || appointment?.v2_status === 'scheduled'
    || appointment?.status === 'booked';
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
    enabled: Boolean(rustV2Mode && !updating && !saved && !isError && appointment && canReschedule && currentStart),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const selectedSlot = saved || slotsLoading || slotsError ? null : slots.find((slot) => slot.id === selectedSlotId);

  // Handle successful appointment update
  const handleSuccess = (updatedAppointment) => {
    navigate(`/appointments/${updatedAppointment.id}`);
  };

  const handleRustV2Submit = () => {
    if (!selectedSlot || !canReschedule || updating) return;
    if (Date.parse(selectedSlot.start) <= Date.now()) {
      setSelectedSlotId(null);
      void refreshSlots();
      toast.error('That time has passed. Choose another slot.');
      return;
    }
    mutate({ id, patientId: appointment.patient_id, data: { start_time: selectedSlot.start, end_time: selectedSlot.end } }, {
      onSuccess: (saved) => {
        toast.success('Appointment updated successfully');
        handleSuccess(saved);
      },
      onError: (error) => {
        setSelectedSlotId(null);
        toast.error(error.message || 'Failed to update appointment');
      },
    });
  };

  // Handle back navigation
  const handleBack = () => {
    navigate(`/appointments/${id}`);
  };
  
  const pageMeta = usePageMeta({
    title: 'Edit Appointment | Hospital Management System',
    breadcrumbs: [
      { label: 'Schedule', path: '/appointments' },
      { label: 'Edit Appointment', path: `/appointments/${id}/edit` },
    ],
  });

  if (isError || (!loading && !appointment)) {
    return <PageShell>{pageMeta}<AppointmentDetailErrorState onBack={() => navigate('/appointments')} /></PageShell>;
  }

  return (
    <PageShell>
      {pageMeta}
      <div className="space-y-6 p-6">
        <Button variant="ghost" onClick={handleBack} disabled={updating} className="pl-0">
          <ArrowLeft className="mr-2 size-4" />
          Back to Appointment Details
        </Button>
        
        <PageHeader
          title="Edit Appointment"
          description="Update the details of this appointment"
          wrap={false}
          className="border-none bg-transparent p-0"
          titleClassName="text-3xl"
        />
        
        <Card>
          <CardHeader>
            <CardTitle>Appointment Details</CardTitle>
            <CardDescription>
              Modify the appointment information below
            </CardDescription>
          </CardHeader>
          <CardContent>
            {loading ? (
              <div className="space-y-4">
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-10 w-full" />
                <Skeleton className="h-20 w-full" />
              </div>
            ) : rustV2Mode ? (
              <div className="space-y-6">
                <div className="rounded-lg border border-border bg-muted/30 p-4">
                  <div className="break-words text-base font-medium text-foreground">
                    {appointment.patient_name} {appointment.patient_mrn && <span>· {appointment.patient_mrn}</span>}
                  </div>
                  <div className="mt-1 text-sm text-muted-foreground">
                    Current appointment time
                  </div>
                  <div className="mt-2 font-display text-xl text-foreground">
                    {formatAppointmentTime(appointment.start_time || appointment.start)}
                  </div>
                  <p className="mt-1 font-mono text-xs text-muted-foreground">
                    {sessionId ? 'Only future slots in the original clinic session are eligible.' : 'Choose a future start time.'}
                  </p>
                </div>

                {!canReschedule ? (
                  <div className="rounded-lg border border-border p-4 font-mono text-sm text-muted-foreground">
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
                    <div className="rounded-lg border border-border p-4 font-mono text-sm text-muted-foreground">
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

                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleBack}
                    disabled={updating}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    onClick={handleRustV2Submit}
                    disabled={updating || !selectedSlot || !canReschedule}
                  >
                    {updating ? 'Saving...' : 'Save Changes'}
                  </Button>
                </div>
              </div>
            ) : (
              <AppointmentForm 
                initialData={legacyFormValues(appointment)}
                onSuccess={handleSuccess}
                isEditing={true}
              />
            )}
          </CardContent>
        </Card>
      </div>
    </PageShell>
  );
}

export default AppointmentEditPage;
