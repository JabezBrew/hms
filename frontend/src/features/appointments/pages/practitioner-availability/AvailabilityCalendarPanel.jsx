import DoctorAvailabilityCalendar from '@/features/appointments/components/DoctorAvailabilityCalendar';
import { SearchBar } from '@/components/ui/search-bar';

export function AvailabilityCalendarPanel({
  isDoctor,
  practitionerOptions,
  practitionersLoading,
  selectedPractitioner,
  onPractitionerChange,
  onSearchChange,
  onSlotSelect,
}) {
  return (
    <div className="bg-card rounded-xl border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-heading text-base font-semibold text-foreground">
          {isDoctor ? 'My Availability' : 'Availability Calendar'}
        </h2>
        {!isDoctor && (
          <div className="min-w-0 w-full @[34rem]/availability:w-72">
            <SearchBar
              options={practitionerOptions}
              value={selectedPractitioner}
              onChange={onPractitionerChange}
              onInputChange={onSearchChange}
              aria-label="Practitioner"
              placeholder="Search practitioners…"
              emptyMessage={practitionersLoading ? 'Searching...' : 'No practitioners found'}
              maxHeight="20rem"
              isLoading={practitionersLoading}
            />
          </div>
        )}
      </div>

      {!selectedPractitioner ? (
        <p className="mt-3 text-sm text-muted-foreground">
          {isDoctor
            ? 'Your account is not linked to a practitioner profile. Contact your administrator.'
            : 'Select a practitioner to see their available times.'}
        </p>
      ) : (
        <div className="mt-4">
          <DoctorAvailabilityCalendar
            practitionerId={selectedPractitioner}
            onSlotSelect={onSlotSelect}
          />
        </div>
      )}
    </div>
  );
}
