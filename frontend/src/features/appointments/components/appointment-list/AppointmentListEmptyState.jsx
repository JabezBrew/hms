import CalendarIcon from 'lucide-react/dist/esm/icons/calendar.js';
import Plus from 'lucide-react/dist/esm/icons/plus.js';

import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

export function AppointmentListEmptyState({ onCreateAppointment, onClearFilters }) {
  return (
    <div
      className={cn(
        'rounded-lg border border-border bg-card/50 px-3 py-6 text-center',
        'animate-chronicle-enter'
      )}
    >
      <div className="mx-auto mb-4 flex size-10 items-center justify-center rounded-full bg-muted">
        <CalendarIcon className="size-5 text-muted-foreground" />
      </div>
      <h3 className="mb-2 font-display text-xl text-foreground">No Appointments Found</h3>
      <p className="mb-6 text-sm text-muted-foreground">
        {onClearFilters ? 'No appointments match your current filters.' : 'No appointments are available.'}
      </p>
      {onClearFilters ? (
        <Button variant="outline" onClick={onClearFilters}>Clear filters</Button>
      ) : onCreateAppointment && (
        <Button onClick={onCreateAppointment}>
          <Plus className="size-4" />
          Create New Appointment
        </Button>
      )}
    </div>
  );
}
