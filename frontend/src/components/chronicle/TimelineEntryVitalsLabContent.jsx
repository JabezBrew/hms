import { LabReportReadings } from './LabReportReadings';
import { OrderedDefinitionDetails } from '@/features/laboratory/ordered-definition/components/OrderedDefinitionDetails';
import { SCALAR_VITAL_LABELS } from '@/features/patients/chronicle/scalarVitals';
import ChevronDown from 'lucide-react/dist/esm/icons/chevron-down.js';
import ChevronUp from 'lucide-react/dist/esm/icons/chevron-up.js';
import { useState } from 'react';

import { cn } from '@/lib/utils';

function groupedVitalItems(vitals) {
  const bloodPressure = vitals.blood_pressure
    || (vitals.blood_pressure_systolic && vitals.blood_pressure_diastolic
      ? `${vitals.blood_pressure_systolic}/${vitals.blood_pressure_diastolic}`
      : null);

  return [
    { label: 'Temp', value: vitals.temperature, unit: '°C' },
    { label: 'BP', value: bloodPressure, unit: '' },
    { label: 'HR', value: vitals.heart_rate || vitals.pulse, unit: ' bpm' },
    { label: 'SpO2', value: vitals.spo2 || vitals.oxygen_saturation, unit: '%' },
    { label: 'RR', value: vitals.respiratory_rate, unit: '/min' },
  ];
}

export const VitalsContent = ({ vitals }) => {
  if (!vitals) return null;

  const label = SCALAR_VITAL_LABELS.get(vitals.entry_type) || vitals.entry_type?.replaceAll('_', ' ');
  const items = label
    ? [{ label, value: vitals.value, unit: vitals.unit ? ` ${vitals.unit}` : '' }]
    : groupedVitalItems(vitals);
  const vitalItems = items.filter(item => item.value !== null && item.value !== undefined && String(item.value).trim() !== '');

  return (
    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
      {vitalItems.map((item) => (
        <div key={item.label} className="flex flex-wrap items-baseline gap-x-2">
          <div className="font-mono text-lg text-foreground">
            {item.value}{item.unit}
          </div>
          <div className="-order-1 text-sm text-muted-foreground">
            {item.label}
          </div>
        </div>
      ))}
    </div>
  );
};

const clock = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const datedClock = new Intl.DateTimeFormat('en-US', {
  month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function LabTimes({ result }) {
  const steps = [
    ['Ordered', result.ordered_at],
    ['Collected', result.collected_at],
    ['Reported', result.reported_at],
  ].flatMap(([label, instant]) => {
    const date = instant && new Date(instant);
    return date && Number.isFinite(date.getTime()) ? [{ label, instant, date }] : [];
  });
  if (!steps.length) return null;
  const event = new Date(result.reported_at || result.entered_at || result.ordered_at);
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {steps.map(({ label, instant, date }) => (
        <span key={label}>
          {label}{' '}
          <time className="font-mono" dateTime={instant}>
            {(event.toDateString() === date.toDateString() ? clock : datedClock).format(date)}
          </time>
        </span>
      ))}
    </div>
  );
}

function LabFlags({ result }) {
  return (
    <>
        {result.value != null && result.ordered_definition && (
          <span className={result.is_critical ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
            {result.is_critical ? 'Critical' : 'Not assessed'}
          </span>
        )}
        {result.is_abnormal && <span className="badge-chronicle-rose">{result.abnormal_flag || 'ABNORMAL'}</span>}
    </>
  );
}

function RecordedLabResult({ result, detail, sharedTimes = false }) {
  const hasValue = result.value != null;
  const pending = result.status === 'pending' || result.status === 'entered';
  const status = pending ? (result.status === 'pending' ? 'Pending' : 'Awaiting verification') : result.status;
  return (
    <div className="min-w-0 space-y-1">
      <div className="lab-timeline-report">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <h4 className="font-medium">{result.test_name === '' ? 'Blank text' : result.test_name}</h4>
          {hasValue && (
            <LabReportReadings result={result} detail={detail}>
              <span className={cn('font-mono text-lg', (result.is_critical || result.is_abnormal) && 'text-destructive')}>
                {result.value} {result.unit}
              </span>
            </LabReportReadings>
          )}
          {status && <span className="text-xs font-medium capitalize">{status.replaceAll('_', ' ')}</span>}
          {result.specimen_type && <span className="text-xs text-muted-foreground">{result.specimen_type}</span>}
          {result.reference_range && <span className="font-mono text-xs text-muted-foreground">Ref: {result.reference_range}</span>}
          <LabFlags result={result} />
        </div>
      </div>
      {!sharedTimes && <LabTimes result={result} />}
      {detail && <OrderedDefinitionDetails definition={result.ordered_definition} currentLabel={result.test_name} />}
    </div>
  );
}

export const LabResultContent = ({ result, detail = false }) => {
  const [isExpanded, setIsExpanded] = useState(false);

  if (!result) return null;
  if (result.panelReadings?.length) {
    const [first] = result.panelReadings;
    const sharedTimes = result.panelReadings.every(row =>
      row.reported_at === first.reported_at && row.collected_at === first.collected_at && row.ordered_at === first.ordered_at);
    return (
      <section className="lab-timeline-panel" aria-label={result.test_name}>
        <h4>{result.test_name} <span className="text-xs font-normal text-muted-foreground">Panel · {result.panelReadings.length} shown</span></h4>
        {result.panelReadings.map(row => (
          <RecordedLabResult key={row.id} result={row} detail={detail} sharedTimes={sharedTimes} />
        ))}
        {sharedTimes && <LabTimes result={first} />}
      </section>
    );
  }

  if ((result.ordered_definition || result.test_name) && !result.results) {
    return <RecordedLabResult result={result} detail={detail} />;
  }

  const { results_summary: summary, results, order_number, priority_display } = result;

  const getFlagStyle = (flag, isCritical) => {
    if (isCritical) return 'text-rose-600 bg-rose-50 dark:bg-rose-900/20 font-semibold';
    if (flag === 'low' || flag === 'high' || flag === 'abnormal') {
      return 'text-amber-600 bg-amber-50 dark:bg-amber-900/20';
    }
    return 'text-emerald-600';
  };

  const getFlagLabel = (flag) => {
    const labels = {
      critical_low: '↓↓ CRITICAL',
      critical_high: '↑↑ CRITICAL',
      low: '↓ Low',
      high: '↑ High',
      abnormal: '⚠ Abnormal',
      normal: '✓',
    };
    return labels[flag] || flag;
  };

  const abnormalResults = Array.isArray(results)
    ? results.filter(r => r.is_abnormal || r.is_critical)
    : [];

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3 flex-wrap">
        <span className="font-mono text-xs text-muted-foreground">
          {order_number}
        </span>
        {priority_display && priority_display !== 'Routine' && (
          <span className="badge-chronicle-rose text-[10px]">
            {priority_display.toUpperCase()}
          </span>
        )}

        <div className="flex items-center gap-2 ml-auto">
          {summary?.critical > 0 && (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-rose-100 text-rose-700 dark:bg-rose-900/30 dark:text-rose-400">
              {summary.critical} critical
            </span>
          )}
          {summary?.abnormal > 0 && (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400">
              {summary.abnormal} abnormal
            </span>
          )}
          {summary?.normal > 0 && (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400">
              {summary.normal} normal
            </span>
          )}
        </div>
      </div>

      {!isExpanded && results && results.length > 0 && (
        <div className="space-y-1.5">
          {abnormalResults.slice(0, 3).map((r) => (
            <div
              key={r.id || r.test_id || r.test_name || `${r.value}-${r.unit}-${r.reference_range || 'result'}`}
              className={cn(
                'flex items-center justify-between px-2 py-1 rounded text-sm',
                r.is_critical ? 'bg-rose-50 dark:bg-rose-900/10' : 'bg-amber-50 dark:bg-amber-900/10'
              )}
            >
              <span className="font-mono text-xs text-muted-foreground">
                {r.test_name}
              </span>
              <div className="flex items-center gap-2">
                <span className={cn(
                  'font-mono text-sm font-medium',
                  r.is_critical ? 'text-rose-600' : 'text-amber-600'
                )}>
                  {r.value} {r.unit}
                </span>
                <span className={cn(
                  'text-[10px] font-mono',
                  getFlagStyle(r.flag, r.is_critical)
                )}>
                  {getFlagLabel(r.flag)}
                </span>
              </div>
            </div>
          ))}
          {abnormalResults.length > 3 && (
            <p className="text-xs text-muted-foreground font-mono pl-2">
              +{abnormalResults.length - 3} more abnormal…
            </p>
          )}
        </div>
      )}

      {isExpanded && results && results.length > 0 && (
        <div className="border border-border/50 rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted/50">
              <tr>
                <th className="px-3 py-2 text-left font-mono text-xs text-muted-foreground uppercase tracking-wider">
                  Test
                </th>
                <th className="px-3 py-2 text-right font-mono text-xs text-muted-foreground uppercase tracking-wider">
                  Value
                </th>
                <th className="px-3 py-2 text-right font-mono text-xs text-muted-foreground uppercase tracking-wider">
                  Ref Range
                </th>
                <th className="px-3 py-2 text-center font-mono text-xs text-muted-foreground uppercase tracking-wider">
                  Flag
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/30">
              {results.map((r) => (
                <tr
                  key={r.id || r.test_id || r.test_name || `${r.value}-${r.unit}-${r.reference_range || 'result'}`}
                  className={cn(
                    'transition-colors',
                    r.is_critical && 'bg-rose-50/50 dark:bg-rose-900/10',
                    r.is_abnormal && !r.is_critical && 'bg-amber-50/50 dark:bg-amber-900/10'
                  )}
                >
                  <td className="px-3 py-2">
                    <span className="font-mono text-xs text-foreground/80">
                      {r.test_name}
                    </span>
                    {r.test_full_name && r.test_full_name !== r.test_name && (
                      <span className="block text-[10px] text-muted-foreground">
                        {r.test_full_name}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <span className={cn(
                      'font-mono font-medium',
                      r.is_critical ? 'text-rose-600' : r.is_abnormal ? 'text-amber-600' : 'text-foreground'
                    )}>
                      {r.value}
                    </span>
                    <span className="text-muted-foreground ml-1 text-xs">
                      {r.unit}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-xs text-muted-foreground">
                    {r.reference_range || '—'}
                  </td>
                  <td className="px-3 py-2 text-center">
                    <span className={cn(
                      'inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-mono',
                      getFlagStyle(r.flag, r.is_critical)
                    )}>
                      {getFlagLabel(r.flag)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {results && results.length > 0 && (
        <button
          type="button"
          onClick={() => setIsExpanded(!isExpanded)}
          className="flex items-center gap-1 text-xs text-primary hover:text-primary/80 font-mono transition-colors"
        >
          {isExpanded ? (
            <>
              <ChevronUp className="size-3" />
              Hide details
            </>
          ) : (
            <>
              <ChevronDown className="size-3" />
              View all {results.length} results
            </>
          )}
        </button>
      )}
    </div>
  );
};
