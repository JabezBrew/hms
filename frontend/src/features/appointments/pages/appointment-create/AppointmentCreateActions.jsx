import format from 'date-fns/format';
import CheckCircle from 'lucide-react/dist/esm/icons/circle-check-big.js';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import { Button } from '@/components/ui/button';

export function AppointmentCreateActions({
  formReady,
  isWaitlistPromotion,
  onCancel,
  patientName,
  selectedSlot,
  submitting,
}) {
  return (
    <div className="col-span-full flex flex-wrap gap-2 justify-end border-t border-border p-4">
      {selectedSlot && (
        <div className="mr-auto text-sm" role="status">
          {patientName && <p className="font-medium">{patientName}</p>}
          <p>
            {selectedSlot.mode === 'capacity_block' && 'Session window · '}
            {format(new Date(selectedSlot.start), 'd MMM yyyy, h:mm a')} – {format(new Date(selectedSlot.end), 'h:mm a')}
          </p>
          {Date.parse(selectedSlot.end) <= Date.now() && (
            <p className="font-medium text-amber-800 dark:text-amber-300">This time has already passed. Check the date before booking.</p>
          )}
        </div>
      )}
      <Button
        type="submit"
        className="max-w-full bg-primary hover:bg-primary/90"
        disabled={submitting || !formReady}
      >
        {submitting ? (
          <>
            <LoadingSpinner className="mr-2 size-4" />
            Scheduling
          </>
        ) : (
          <>
            <CheckCircle className="mr-2 size-4" />
            {isWaitlistPromotion ? 'Promote to Appointment' : 'Schedule Appointment'}
          </>
        )}
      </Button>
      <Button
        type="button"
        variant="outline"
        onClick={onCancel}
        disabled={submitting}
      >
        Cancel
      </Button>
    </div>
  );
}
