import ChevronLeft from 'lucide-react/dist/esm/icons/chevron-left.js';
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.js';
import { LoadingSpinner } from '@/components/ui/loading-spinner';
import format from 'date-fns/format';
import isSameDay from 'date-fns/isSameDay';

import { Button } from '@/components/ui/button';
import { Calendar } from '@/components/ui/calendar';

const monthNames = Array.from({ length: 12 }, (_, index) => format(new Date(2000, index, 1), 'MMMM'));

function CalendarCaption({ id, displayMonth }) {
  return <span id={id} className="sr-only">{format(displayMonth, 'MMMM yyyy')}</span>;
}

function MonthSelectors({ month, onChange }) {
  const currentYear = new Date().getFullYear();
  const earliest = Math.min(month.getFullYear(), currentYear - 100);
  const latest = Math.max(month.getFullYear(), currentYear + 10);
  const years = Array.from({ length: latest - earliest + 1 }, (_, index) => earliest + index);
  const control = 'min-w-0 rounded-md border border-input bg-card px-1 py-1.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring';
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-center gap-1">
      <select aria-label="Month" className={control} value={month.getMonth()}
        onChange={(event) => onChange(new Date(month.getFullYear(), Number(event.target.value), 1))}>
        {monthNames.map((name, index) => <option key={name} value={index}>{name}</option>)}
      </select>
      <select aria-label="Year" className={control} value={month.getFullYear()}
        onChange={(event) => onChange(new Date(Number(event.target.value), month.getMonth(), 1))}>
        {years.map((year) => <option key={year} value={year}>{year}</option>)}
      </select>
    </div>
  );
}

export function AvailabilityCalendarPanel({
  availableDates,
  currentMonth,
  goToNextMonth,
  goToPreviousMonth,
  handleSelect,
  isLoading,
  selectedDate,
  setCurrentMonth,
  unavailableDates,
}) {
  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-border/50 p-2">
        <div className="flex items-center justify-between gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label="Previous month"
            onClick={goToPreviousMonth}
            className="size-8 p-0"
          >
            <ChevronLeft className="size-4" />
          </Button>
          <MonthSelectors month={currentMonth} onChange={setCurrentMonth} />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label="Next month"
            onClick={goToNextMonth}
            className="size-8 p-0"
          >
            <ChevronRight className="size-4" />
          </Button>
        </div>

        {isLoading ? (
          <div className="flex h-[300px] items-center justify-center">
            <LoadingSpinner className="size-8 text-muted-foreground" />
          </div>
        ) : (
          <Calendar
            mode="single"
            components={{ Caption: CalendarCaption }}
            disabled={(day) => !availableDates.some((date) => isSameDay(date, day))}
            selected={selectedDate}
            onSelect={handleSelect}
            month={currentMonth}
            onMonthChange={setCurrentMonth}
            className="flex w-full justify-center px-0"
            modifiers={{
              available: availableDates.filter((day) => !selectedDate || !isSameDay(day, selectedDate)),
              unavailable: unavailableDates,
            }}
            modifiersClassNames={{
              available: 'bg-emerald-500/20 text-emerald-700 font-medium hover:bg-emerald-500/30 dark:text-emerald-400',
              unavailable: 'bg-rose-500/10 text-rose-700 font-medium cursor-not-allowed disabled:opacity-100 dark:text-rose-300',
              selected: 'bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground focus:bg-primary focus:text-primary-foreground',
            }}
          />
        )}
      </div>

      <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-sm">
        <div className="flex items-center gap-2">
          <div className="size-3 rounded-full border border-emerald-500/50 bg-emerald-500/30" />
          <span className="text-muted-foreground">Available</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="size-3 rounded-full border border-rose-500/30 bg-rose-500/20" />
          <span className="text-muted-foreground">Unavailable</span>
        </div>
      </div>
    </div>
  );
}
