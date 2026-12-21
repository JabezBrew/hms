import { isRustV2ApiMode } from '@/lib/api/v2/runtime';
import { serviceName } from '../../services/presentation';

import { Badge } from '@/components/ui/badge';
import {
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { SearchBar } from '@/components/ui/search-bar';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';

function AppointmentCreatePatientField({
  form,
  isLoadingPatients,
  patientOptions,
  setPatientSearchQuery,
  submitting,
}) {
  return (
    <div className="space-y-2">
      <FormField
        control={form.control}
        name="patientId"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Patient</FormLabel>
            <FormControl>
              <SearchBar
                options={patientOptions}
                value={field.value}
                onChange={(value) => {
                  field.onChange(value ?? '');
                  setPatientSearchQuery('');
                }}
                onInputChange={(query) => {
                  if (field.value && query) field.onChange('');
                  setPatientSearchQuery(query);
                }}
                placeholder="Search patients..."
                emptyMessage={isLoadingPatients ? 'Searching...' : 'No patients found.'}
                disabled={submitting}
                maxHeight="15rem"
                isLoading={isLoadingPatients}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </div>
  );
}

function AppointmentCreateClinicField({
  clinics,
  form,
  handleClinicChange,
  selectedClinic,
  submitting,
}) {
  return (
    <div className="space-y-2">
      <FormField
        control={form.control}
        name="clinicId"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Clinic</FormLabel>
            <Select
              onValueChange={(value) => handleClinicChange(value, field.onChange)}
              value={field.value}
              disabled={submitting}
            >
              <FormControl>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Select clinic..." />
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                {clinics.length > 0 ? clinics.map((clinic) => (
                  <SelectItem key={clinic.id} value={clinic.id}>
                    <div className="flex items-center gap-2">
                      <span>{clinic.name}</span>
                      <span className="text-xs text-muted-foreground capitalize">
                        ({clinic.booking_mode === 'clinic_pool' ? 'Pool' : 'Direct'})
                      </span>
                    </div>
                  </SelectItem>
                )) : (
                  <SelectItem value="none" disabled>
                    No clinics available
                  </SelectItem>
                )}
              </SelectContent>
            </Select>
            <FormMessage />
          </FormItem>
        )}
      />
      {selectedClinic?.waitlist_enabled && (
        <Badge variant="outline" className="border-amber-400/60 bg-amber-100/40 text-amber-700 dark:text-amber-300">
          Auto waitlist enabled
        </Badge>
      )}
    </div>
  );
}

function AppointmentCreatePractitionerField({
  form,
  handlePractitionerChange,
  isLoadingPractitioners,
  isPoolClinic,
  practitionerOptions,
  setPractitionerSearchQuery,
  submitting,
  watchClinicId,
}) {
  return (
    <div className="space-y-2">
      {isPoolClinic ? (
        <p className="text-sm text-muted-foreground">The clinic assigns a doctor at check-in.</p>
      ) : (
        <FormField
          control={form.control}
          name="practitionerId"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Doctor</FormLabel>
              <FormControl>
                <SearchBar
                  options={practitionerOptions}
                  value={field.value}
                  onChange={(value) => handlePractitionerChange(value, field.onChange)}
                  onInputChange={setPractitionerSearchQuery}
                  placeholder={watchClinicId ? 'Search doctors...' : 'Select clinic first...'}
                  emptyMessage={isLoadingPractitioners ? 'Searching...' : 'No doctors found.'}
                  disabled={submitting || !watchClinicId}
                  maxHeight="15rem"
                  isLoading={isLoadingPractitioners}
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

function AppointmentCreateTypeField({
  appointmentTypes,
  clearSelectedTime,
  form,
  submitting,
}) {
  return (
    <div className="space-y-2">
      <FormField
        control={form.control}
        name="appointmentTypeId"
        render={({ field }) => (
          <FormItem>
            <FormLabel>Appointment Type</FormLabel>
            <Select
              onValueChange={(value) => {
                field.onChange(value);
                clearSelectedTime();
              }}
              value={field.value}
              disabled={submitting}
            >
              <FormControl>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Select type..." />
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                {Array.isArray(appointmentTypes) ? appointmentTypes.map((type) => (
                  <SelectItem key={type.id} value={type.id}>
                    <div className="flex items-center gap-2">
                      <span>{isRustV2ApiMode() ? serviceName(type) : type.name}</span>
                      <span className="text-xs text-muted-foreground">({type.duration_minutes ?? type.default_duration_minutes}min)</span>
                    </div>
                  </SelectItem>
                )) : (
                  <SelectItem value="none" disabled>
                    No types available
                  </SelectItem>
                )}
              </SelectContent>
            </Select>
            <FormMessage />
          </FormItem>
        )}
      />
    </div>
  );
}

function AppointmentCreateNotesFields({
  form,
  selectedSlotRequiresOverbook,
  submitting,
}) {
  return (
    <div className="grid gap-4 @[36rem]/booking:grid-cols-2 @[52rem]/booking:grid-cols-1">
      {selectedSlotRequiresOverbook ? (
        <FormField
          control={form.control}
          name="overbookReason"
          render={({ field }) => (
            <FormItem className="col-span-full">
              <label
                htmlFor="overbook-reason"
                className="text-sm font-medium text-amber-700 dark:text-amber-300"
              >
                Overbooking Approval Reason
              </label>
              <FormControl>
                <Textarea
                  id="overbook-reason"
                  placeholder="Clinician or supervisor approval"
                  className="h-16 resize-y border-amber-400/60 bg-amber-50/40 text-sm"
                  {...field}
                  disabled={submitting}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      ) : null}

      <FormField
        control={form.control}
        name="description"
        render={({ field }) => (
          <FormItem>
            <label
              htmlFor="appointment-description"
              className="text-sm font-medium"
            >
              Reason for Visit
            </label>
            <FormControl>
              <Textarea
                id="appointment-description"
                placeholder="Brief description..."
                className="resize-y h-16 text-sm"
                {...field}
                disabled={submitting}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />

      <FormField
        control={form.control}
        name="comment"
        render={({ field }) => (
          <FormItem>
            <label
              htmlFor="appointment-comment"
              className="text-sm font-medium"
            >
              Additional Notes
            </label>
            <FormControl>
              <Textarea
                id="appointment-comment"
                placeholder="Special instructions..."
                className="resize-y h-16 text-sm"
                {...field}
                disabled={submitting}
              />
            </FormControl>
            <FormMessage />
          </FormItem>
        )}
      />
    </div>
  );
}

export function AppointmentCreateSidebar({
  appointmentTypes,
  clearSelectedTime,
  clinicState,
  clinics,
  form,
  handleClinicChange,
  handlePractitionerChange,
  patientOptions,
  practitionerOptions,
  selectedSlotRequiresOverbook,
  setPatientSearchQuery,
  setPractitionerSearchQuery,
  searchState,
  submissionState,
}) {
  const { isPoolClinic, selectedClinic, watchClinicId } = clinicState;
  const { isLoadingPatients, isLoadingPractitioners } = searchState;
  const { submitting } = submissionState;

  return (
    <div className="grid min-w-0 content-start gap-4 border-border bg-card/30 p-4 @[36rem]/booking:grid-cols-2 @[52rem]/booking:grid-cols-1 @[52rem]/booking:border-r">
      <AppointmentCreatePatientField
        form={form}
        isLoadingPatients={isLoadingPatients}
        patientOptions={patientOptions}
        setPatientSearchQuery={setPatientSearchQuery}
        submitting={submitting}
      />

      <AppointmentCreateClinicField
        clinics={clinics}
        form={form}
        handleClinicChange={handleClinicChange}
        selectedClinic={selectedClinic}
        submitting={submitting}
      />

      <AppointmentCreatePractitionerField
        form={form}
        handlePractitionerChange={handlePractitionerChange}
        isLoadingPractitioners={isLoadingPractitioners}
        isPoolClinic={isPoolClinic}
        practitionerOptions={practitionerOptions}
        setPractitionerSearchQuery={setPractitionerSearchQuery}
        submitting={submitting}
        watchClinicId={watchClinicId}
      />

      <AppointmentCreateTypeField
        appointmentTypes={appointmentTypes}
        clearSelectedTime={clearSelectedTime}
        form={form}
        submitting={submitting}
      />

      <div className="col-span-full border-t border-border/50 pt-4">
        <AppointmentCreateNotesFields
          form={form}
          selectedSlotRequiresOverbook={selectedSlotRequiresOverbook}
          submitting={submitting}
        />
      </div>
    </div>
  );
}
