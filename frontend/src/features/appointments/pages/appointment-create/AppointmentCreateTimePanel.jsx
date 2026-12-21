import {
  FormControl,
  FormField,
  FormItem,
  FormMessage,
} from '@/components/ui/form';
import DoctorAvailabilityCalendar from '@/features/appointments/components/DoctorAvailabilityCalendar';

function AppointmentCreateEmptyState({ description, title }) {
  return (
    <div className="border-t border-border pt-4">
      <h3 className="text-sm font-medium text-foreground">{title}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{description}</p>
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
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <h2 className="font-display text-lg font-medium text-foreground">Select Date & Time</h2>
        {seriesEntry && <div className="ml-auto">{seriesEntry}</div>}
      </div>

      {selectedPatientName && (
        <div className="mb-4 break-words text-sm [overflow-wrap:anywhere]">
          <p className="font-medium">{selectedPatientName}</p>
          <p className="text-muted-foreground">
            {[
              selectedClinicName,
              selectedTypeName,
              isPoolClinic ? 'Doctor assigned at check-in' : selectedPractitionerName,
            ].filter(Boolean).join(' · ')}
          </p>
        </div>
      )}

      {!watchClinicId ? (
        <AppointmentCreateEmptyState
          title="Select a clinic"
          description="Available dates and times will appear here."
        />
      ) : requiresPractitioner && !watchPractitionerId ? (
        <AppointmentCreateEmptyState
          title="Select a Doctor"
          description="Choose a doctor to see their available times."
        />
      ) : !serviceAvailable ? (
        <AppointmentCreateEmptyState
          title="Confirm an active service"
          description="Choose an active service to check availability."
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
