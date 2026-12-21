import ChevronDown from 'lucide-react/dist/esm/icons/chevron-down.js';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { formatVitalUnit } from './scalarVitals';

const date = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

// Keep clinically trivial wiggles (e.g. -0.1 °C or -1 bpm) visually calm instead
// of stretching them across the full sparkline height.
function clinicalMinSpan(name, unit) {
  switch (name) {
    case 'HR':
    case 'Pulse':
      return 20;
    case 'SpO2':
      return 6;
    case 'BP':
      return 30;
    case 'Temp':
    case 'Temperature':
      return unit?.includes('F') ? 3.6 : 2;
    case 'RR':
      return 8;
    default:
      return 0;
  }
}

function change(current, previous) {
  const diff = Number((current - previous).toFixed(3));
  if (diff === 0 && current !== previous) return current > previous ? '↑' : '↓';
  return diff > 0 ? `+${diff}` : String(diff);
}

function Sparkline({ points, minSpan = 0 }) {
  const values = points.flatMap(point => point.values);
  const rawLow = Math.min(...values);
  const rawHigh = Math.max(...values);
  const spanY = Math.max(rawHigh - rawLow, minSpan);
  const low = (rawLow + rawHigh) / 2 - spanY / 2;
  const first = points[0].time;
  const span = points.at(-1).time - first;
  const x = time => 3 + 56 * (time - first) / span;
  const y = value => spanY ? 21 - 18 * ((value - low) / spanY) : 12;
  return (
    <svg aria-hidden="true" viewBox="0 0 62 24" width="62" height="24" className="chronicle-vital-line text-primary">
      {points[0].values.map((_, index) => (
        <g key={index === 0 ? 'primary' : 'diastolic'}>
          <polyline fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"
            strokeDasharray={index ? '3 2' : undefined}
            points={points.map(p => `${x(p.time)},${y(p.values[index])}`).join(' ')} />
          {points.map(point => (
            <circle key={point.time} cx={x(point.time)} cy={y(point.values[index])}
              r={point === points.at(-1) ? 2.3 : 1.5} fill="currentColor" />
          ))}
        </g>
      ))}
    </svg>
  );
}

export function VitalTrend({ vital, children }) {
  const points = vital.history;
  if (!points || points.length < 2) return children;
  const unit = formatVitalUnit(vital.unit);
  const delta = points.at(-1).values.map((value, i) => change(value, points.at(-2).values[i])).join('/');
  const minSpan = clinicalMinSpan(vital.name, unit);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="chronicle-vital-trigger group cursor-pointer rounded-md border border-transparent text-left transition-colors hover:border-border/70 hover:bg-card/85 data-[state=open]:border-border data-[state=open]:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={`${vital.name} ${vital.value}${unit ? ` ${unit}` : ''}, change ${delta} since previous reading. Show ${points.length} readings`}
        >
          {children}
          <span className="chronicle-vital-delta text-xs font-mono text-muted-foreground">
            <span>{delta}</span>
            <ChevronDown
              aria-hidden="true"
              className="size-3 shrink-0 opacity-45 transition-transform duration-150 group-hover:opacity-90 group-data-[state=open]:rotate-180 group-data-[state=open]:opacity-90"
            />
          </span>
          <Sparkline points={points} minSpan={minSpan} />
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label={`${vital.name} readings`} className="max-w-[calc(100vw-1rem)] space-y-2 p-3 text-sm">
        <p className="font-semibold">{vital.name}{unit ? ` · ${unit}` : ''}</p>
        {points[0].values.length === 2 && <p className="text-xs text-muted-foreground">Solid systolic · Dashed diastolic</p>}
        <dl className="space-y-1">
          {points.map(point => (
            <div key={point.time} className="flex justify-between gap-2">
              <dt className="text-muted-foreground">{date.format(point.time)}</dt>
              <dd className="font-mono">{point.value}</dd>
            </div>
          ))}
        </dl>
        <p className="text-xs text-muted-foreground">Change since previous reading · {delta}{unit ? ` ${unit}` : ''}</p>
      </PopoverContent>
    </Popover>
  );
}
