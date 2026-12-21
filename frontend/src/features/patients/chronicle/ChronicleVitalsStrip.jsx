import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import Plus from 'lucide-react/dist/esm/icons/plus.js';
import { useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { formatVitalUnit } from './scalarVitals';
import { VitalTrend } from './VitalTrend';
import { vitalSnapshot } from './vitalSnapshot';

const fullStamp = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const sameYearStamp = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const timeOnly = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function measuredAt(timestamp, nowMs = Date.now()) {
  const date = timestamp && new Date(timestamp);
  if (!date || !Number.isFinite(date.getTime())) return 'Time unavailable';
  const now = new Date(nowMs);
  if (date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate()) {
    return `Today, ${timeOnly.format(date)}`;
  }
  if (date.getFullYear() === now.getFullYear()) return sameYearStamp.format(date);
  return fullStamp.format(date);
}

function fullMeasuredAt(timestamp) {
  const date = timestamp && new Date(timestamp);
  return date && Number.isFinite(date.getTime()) ? fullStamp.format(date) : undefined;
}

function unitGapClass(unit) {
  if (unit === '%') return 'ml-0';
  if (unit === '°C' || unit === '°F') return 'ml-0.5';
  return 'ml-1';
}

function ReadingAge({ timestamp }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const minutes = Math.floor((now - Date.parse(timestamp)) / 60000);
  if (!Number.isFinite(minutes) || minutes < 0) return null;
  const age = minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
  return <span className="text-xs text-muted-foreground">{minutes === 0 ? 'Just now' : `${age} ago`}</span>;
}

function VitalValue({ vital }) {
  const unit = formatVitalUnit(vital.unit);
  return (
    <span className={cn('chronicle-vital-value block font-mono text-base font-semibold tracking-tight text-foreground', vital.is_abnormal && 'text-destructive')}>
      {vital.value}
      {unit && (
        <span className={cn(
          'inline-block max-w-full text-xs font-normal',
          unitGapClass(unit),
          vital.is_abnormal ? 'text-destructive/80' : 'text-muted-foreground',
        )}>
          {unit}
        </span>
      )}
      {vital.is_abnormal && <span className="ml-1 inline-flex items-center gap-1 text-xs font-medium"><AlertTriangle aria-hidden="true" className="size-3.5" />{vital.abnormal_direction || 'Abnormal'}</span>}
    </span>
  );
}

function Measurement({ vital, sharedTime }) {
  return (
    <div className="chronicle-vital min-w-0 border-l border-border/80 px-2.5 sm:px-3 [overflow-wrap:anywhere]">
      <VitalTrend vital={vital}>
        <span className="chronicle-vital-label block text-xs font-medium text-muted-foreground">{vital.name}</span>
        <VitalValue vital={vital} />
      </VitalTrend>
      {vital.timestamp !== sharedTime && (
        <p className="text-xs text-muted-foreground" title={fullMeasuredAt(vital.timestamp)}>
          {measuredAt(vital.timestamp)}
        </p>
      )}
    </div>
  );
}

function layoutVitals(vitals) {
  const separate = vitals.some(v => v.history) && (vitals.length > 7 || vitals.some(v => v.wide));
  const main = separate ? vitals.filter(v => v.history) : vitals;
  const extras = separate ? vitals.filter(v => !v.history) : [];
  const sharedTime = main.length && main.every(vital => vital.timestamp === main[0].timestamp)
    ? main[0].timestamp : null;
  return { main, extras, sharedTime };
}

export function ChronicleVitalsStrip({ vitals: fallback, entries, encounterId, onViewTrends, onRecord }) {
  const vitals = useMemo(() => Array.isArray(entries) ? vitalSnapshot(entries, encounterId) : fallback,
    [entries, encounterId, fallback]);
  const { main, extras, sharedTime } = layoutVitals(vitals);
  return (
    <section aria-label="Recent vitals" className="chronicle-vitals-strip items-center gap-y-2 border-b bg-sidebar px-3 py-2 sm:px-4">
      <div className="chronicle-vitals-heading flex flex-wrap items-center gap-x-2 gap-y-0.5 pr-3">
        <div className="flex items-baseline gap-2 whitespace-nowrap">
          <h2 className="text-sm font-semibold">Recent Vitals</h2>
          {sharedTime && <ReadingAge key={sharedTime} timestamp={sharedTime} />}
        </div>
        {sharedTime && (
          <span className="whitespace-nowrap text-xs text-muted-foreground" title={fullMeasuredAt(sharedTime)}>
            {measuredAt(sharedTime)}
          </span>
        )}
      </div>
      {!main.length && <p className="text-sm text-muted-foreground">No vitals recorded yet.</p>}
      {main.length > 0 && (
        <div className="chronicle-vital-grid grid w-full min-w-0 gap-y-2" style={{ '--vital-count': main.length }}>
          {main.map(vital => <Measurement key={vital.id || vital.name} vital={vital} sharedTime={sharedTime} />)}
        </div>
      )}
      {(onViewTrends || onRecord) && (
        <div className="chronicle-vital-actions flex flex-wrap items-center gap-1.5">
          {onViewTrends && <Button type="button" size="sm" variant="link" className="pointer-coarse:min-h-10 px-1" onClick={onViewTrends}>Trends</Button>}
          {onRecord && (
            <Button type="button" size="sm" variant="outline" onClick={onRecord}>
              <Plus aria-hidden="true" className="size-3.5" />
              Record vitals
            </Button>
          )}
        </div>
      )}
      {extras.length > 0 && (
        <div className="chronicle-vital-extras col-span-full flex flex-wrap items-baseline gap-y-1">
          {extras.map(vital => <Measurement key={vital.id} vital={vital} sharedTime={sharedTime} />)}
        </div>
      )}
    </section>
  );
}
