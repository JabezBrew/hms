import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const stamp = new Intl.DateTimeFormat(undefined, {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

function measuredAt(timestamp) {
  const date = timestamp && new Date(timestamp);
  return date && Number.isFinite(date.getTime()) ? stamp.format(date) : 'Time unavailable';
}

export function ChronicleVitalsStrip({ vitals, onViewTrends }) {
  const sameTime = vitals.length > 0 && vitals.every(vital => vital.timestamp === vitals[0].timestamp);
  return (
    <section aria-label="Recent vitals" className="flex flex-wrap items-center gap-y-2 border-b bg-sidebar px-3 py-2.5 sm:px-4">
      <div className="chronicle-vitals-heading flex w-full flex-wrap items-center gap-2 pr-3">
        <h2 className="text-sm font-semibold">Recent Vitals</h2>
        {sameTime && <span className="text-xs text-muted-foreground">{measuredAt(vitals[0].timestamp)}</span>}
        {onViewTrends && <Button type="button" size="sm" variant="link" className="h-6 px-0" onClick={onViewTrends}>Trends</Button>}
      </div>
      {!vitals.length && <p className="text-sm text-muted-foreground">No vitals recorded yet.</p>}
      {vitals.length > 0 && (
        <div className="chronicle-vital-grid grid w-full min-w-0 gap-y-2" style={{ '--vital-count': vitals.length }}>
          {vitals.map(vital => (
            <div key={vital.id || vital.name} className="chronicle-vital min-w-0 border-l border-border/80 px-2 [overflow-wrap:anywhere]">
              <p className="text-xs font-medium text-muted-foreground">{vital.name}</p>
              <span className={cn('font-mono text-base font-medium', vital.is_abnormal && 'text-destructive')}>
                {vital.value}
                {vital.unit && <span className="ml-1 inline-block max-w-full text-xs">{vital.unit}</span>}
                {vital.is_abnormal && <span className="ml-1 text-xs">{vital.abnormal_direction || 'Abnormal'}</span>}
              </span>
              {!sameTime && <p className="text-xs text-muted-foreground">{measuredAt(vital.timestamp)}</p>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
