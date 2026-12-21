import { Skeleton } from '@/components/ui/skeleton';

const LOADING_ROW_KEYS = ['one', 'two', 'three', 'four', 'five'];

export function AppointmentListLoadingState() {
  return (
    <div role="status" aria-label="Loading appointments" className="space-y-2">
      <Skeleton className="h-9 w-full rounded-md" />
      {LOADING_ROW_KEYS.map((key) => (
        <Skeleton key={key} className="h-14 w-full rounded-md" />
      ))}
    </div>
  );
}
