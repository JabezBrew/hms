import Building2 from 'lucide-react/dist/esm/icons/building-2.js';
import Clock from 'lucide-react/dist/esm/icons/clock.js';
import Stethoscope from 'lucide-react/dist/esm/icons/stethoscope.js';

import {
  FormControl,
  FormField,
  FormItem,
  FormMessage,
} from '@/components/ui/form';
import DoctorAvailabilityCalendar from '@/features/appointments/components/DoctorAvailabilityCalendar';

function AppointmentCreateSummaryCard({ label, value }) {
  return (
    <div className="rounded-lg border border-border/60 bg-card px-3 py-2">
      <p className="text-xs font-mono uppercase tracking-wider text-muted-foreground">{label}</p>
      <p className="text-sm text-foreground break-words mt-1">{value || 'Not selected'}</p>
    </div>
  );
}

function AppointmentCreateEmptyState({
  description,
  icon: Icon,
  title,
}) {
  return (
    <div className="flex flex-col items-center justify-center py-8 text-center">
      <div className="p-6 rounded-full bg-muted/50 mb-6">
        <Icon className="size-12 text-muted-foreground/50" />
      </div>
      <h3 className="text-xl font-medium text-foreground mb-2">{title}</h3>
      <p className="text-muted-foreground max-w-md">
        {description}
      </p>
    </div>
  );
}

export function AppointmentCreateTimePanel({
  clearSelectedTime,
  form,
  handleSlotSelect,
  isPoolClinic,
  requiresPractitioner,
  selectedClinicName,
  selectedPatientName,
  selectedPractitionerName,
  selectedTypeName,
  watchAppointmentTypeId,
  watchClinicId,
  watchPractitionerId,
  seriesEntry,
  serviceAvailable = true,
}) {
  return (
    <div className="min-w-0 p-4 bg-background">
      <div className="flex flex-wrap items-center gap-2 mb-6">
        <Clock className="size-5 text-rose-500" />
        <h2 className="font-display text-lg text-foreground">Select Date & Time</h2>
        {seriesEntry && <div className="ml-auto">{seriesEntry}</div>}
      </div>

      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-2 mb-4">
        <AppointmentCreateSummaryCard label="Patient" value={selectedPatientName} />
        <AppointmentCreateSummaryCard label="Clinic" value={selectedClinicName} />
        <AppointmentCreateSummaryCard
          label="Doctor"
          value={isPoolClinic ? 'Assigned at check-in' : selectedPractitionerName}
        />
        <AppointmentCreateSummaryCard label="Type" value={selectedTypeName} />
      </div>

      {!watchClinicId ? (
        <AppointmentCreateEmptyState
          icon={Building2}
          title="Select a Clinic First"
          description="Choose a clinic to load availability."
        />
      ) : requiresPractitioner && !watchPractitionerId ? (
        <AppointmentCreateEmptyState
          icon={Stethoscope}
          title="Select a Doctor"
          description="This clinic books directly to a doctor, so select a doctor to view available slots."
        />
      ) : !serviceAvailable ? (
        <AppointmentCreateEmptyState
          icon={Clock}
          title="Confirm an active service"
          description="Choose a current active service before loading availability. The original service constraint is kept; no replacement is selected."
        />
      ) : (
        <FormField
          control={form.control}
          name="slotId"
          render={() => (
            <FormItem>
              <FormControl>
                <DoctorAvailabilityCalendar
                  key={JSON.stringify([watchClinicId, watchPractitionerId, watchAppointmentTypeId])}
                  onDateChange={clearSelectedTime}
                  clinicId={watchClinicId}
                  practitionerId={requiresPractitioner ? watchPractitionerId : undefined}
                  serviceId={watchAppointmentTypeId}
                  onSlotSelect={handleSlotSelect}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      )}
    </div>
  );
}
