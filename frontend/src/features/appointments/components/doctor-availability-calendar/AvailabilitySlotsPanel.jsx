import Clock from 'lucide-react/dist/esm/icons/clock.js';
import format from 'date-fns/format';

import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';

import { slotAvailability } from './availabilityUtils';

const LOADING_SLOT_KEYS = ['first', 'second', 'third', 'fourth'];

function SlotCapacityBadge({ availability, isBooked }) {
  if (availability.blocked) return <Badge variant="outline">Blocked</Badge>;
  if (availability.max > 1 && availability.remaining > 0) {
    return (
      <Badge
        variant="secondary"
        className="bg-emerald-500/10 px-1.5 py-0 text-xs text-emerald-700 dark:text-emerald-300"
      >
        {`${availability.remaining}/${availability.max} left`}
      </Badge>
    );
  }

  if (availability.overbook) {
    return (
      <Badge variant="secondary" className="bg-amber-500/10 px-1.5 py-0 text-xs text-amber-700 dark:text-amber-300">
        Overbook
      </Badge>
    );
  }

  if (isBooked) {
    return (
      <Badge variant="secondary" className="bg-rose-500/10 px-1.5 py-0 text-xs text-rose-700 dark:text-rose-300">
        Full
      </Badge>
    );
  }

  return null;
}

function AvailabilitySlotButton({ isSelected, onClick, slot }) {
  const availability = slotAvailability(slot);
  const isBooked = !availability.selectable;
  const isBlock = slot.mode === 'capacity_block';
  const ended = Date.parse(slot.end) <= Date.now();

  return (
    <button
      type="button"
      onClick={() => onClick(slot)}
      disabled={isBooked}
      aria-pressed={isSelected && !isBooked}
      className={cn(
        'flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border p-2 text-left transition-colors',
        isBooked
          ? 'cursor-not-allowed border-rose-500/20 bg-rose-500/5 text-rose-700 dark:text-rose-300'
          : availability.overbook
            ? 'cursor-pointer border-amber-500/30 bg-amber-500/5 text-amber-700 hover:border-amber-500/50 hover:bg-amber-500/10 dark:text-amber-300'
            : 'cursor-pointer border-emerald-500/20 bg-emerald-500/5 text-emerald-700 hover:border-emerald-500/40 hover:bg-emerald-500/10 dark:text-emerald-400',
        isSelected && !isBooked && 'ring-2 ring-primary ring-offset-2'
      )}
    >
      <div className="flex items-center gap-1.5">
        <Clock className={cn(
          'size-4',
          isBooked ? 'text-rose-400' : availability.overbook ? 'text-amber-500' : 'text-emerald-500'
        )} />
        <span className="font-mono text-sm whitespace-nowrap">
          {format(new Date(slot.start), 'h:mm a')} - {format(new Date(slot.end), 'h:mm a')}
        </span>
      </div>
      <SlotCapacityBadge availability={availability} isBooked={isBooked} />
      {(isBlock || ended) && (
        <span className="basis-full text-xs">
          {[isBlock && 'Session window', ended && 'Already ended'].filter(Boolean).join(' · ')}
        </span>
      )}
    </button>
  );
}

function AvailabilitySlotsLoading() {
  return (
    <div className="space-y-2">
      {LOADING_SLOT_KEYS.map((key) => (
        <Skeleton key={key} className="h-12 w-full" />
      ))}
    </div>
  );
}

function AvailabilitySlotsEmpty() {
  return (
    <div className="flex h-[200px] flex-col items-center justify-center rounded-xl border border-border/50 bg-muted/20">
      <Clock className="mb-3 size-10 text-muted-foreground" />
      <p className="text-sm text-muted-foreground">No slots for this date</p>
      <p className="mt-1 text-xs text-muted-foreground">
        Select an available day on the calendar
      </p>
    </div>
  );
}

export function AvailabilitySlotsPanel({
  capacitySummary,
  handleSlotClick,
  isLoading,
  selectedDate,
  selectedDateSlots,
  selectedSlotId,
}) {
  return (
    <div className="min-w-0 space-y-4">
      <div>
        <h3 className="font-semibold text-foreground">
          {format(selectedDate, 'EEEE, MMMM d')}
        </h3>
        <p className="text-sm text-muted-foreground">
          {selectedDateSlots.length > 0
            ? `${capacitySummary.totalRemaining} remaining, ${capacitySummary.totalBooked} booked${capacitySummary.totalOverbookRemaining > 0 ? `, ${capacitySummary.totalOverbookRemaining} overbook` : ''}`
            : 'No scheduled slots'
          }
        </p>
      </div>
      {isLoading ? (
        <AvailabilitySlotsLoading />
      ) : selectedDateSlots.length > 0 ? (
        <div className="grid max-h-[26rem] grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))] gap-2 overflow-y-auto p-1">
          {selectedDateSlots.map((slot) => (
            <AvailabilitySlotButton
              key={slot.id}
              isSelected={selectedSlotId === slot.id}
              onClick={handleSlotClick}
              slot={slot}
            />
          ))}
        </div>
      ) : (
        <AvailabilitySlotsEmpty />
      )}
    </div>
  );
}
