import { readingUnit } from './labReportRows';
import { LabReportReadings, PanelReadings } from './LabReportReadings';
import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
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

function vitalItemsForEntry(vitals) {
  const label = SCALAR_VITAL_LABELS.get(vitals.entry_type) || vitals.entry_type?.replaceAll('_', ' ');
  return label
    ? [{ label, value: vitals.value, unit: vitals.unit ? ` ${vitals.unit}` : '' }]
    : groupedVitalItems(vitals);
}

export const VitalsContent = ({ vitals, round }) => {
  if (!vitals) return null;
  const items = round ? round.flatMap(row => vitalItemsForEntry(row.data)) : vitalItemsForEntry(vitals);
  const vitalItems = items.filter(item => item.value !== null && item.value !== undefined && String(item.value).trim() !== '');

  return (
    <dl className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
      {vitalItems.map((item) => (
        <div key={item.label} className="flex flex-wrap items-baseline gap-x-2">
          <dt className="text-sm text-muted-foreground">{item.label}</dt>
          <dd className="font-mono text-lg text-foreground">
            {item.value}{item.unit}
          </dd>
        </div>
      ))}
    </dl>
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

// Use the reported assessment only. A missing flag never means "normal".
function isCritical(result) {
  return result.is_critical === true || ['critical', 'critical_high', 'critical_low'].includes(result.flag);
}

function isAbnormal(result) {
  return result.is_abnormal === true || ['low', 'high', 'abnormal'].includes(result.flag);
}

function LabWarning({ critical, children }) {
  return (
    <span className={cn('gap-1', critical ? 'badge-chronicle-rose' : 'badge-chronicle-amber')}>
      <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0" />
      {children}
    </span>
  );
}

function LabFlags({ result }) {
  const critical = isCritical(result);
  if (critical || isAbnormal(result)) {
    const flag = result.abnormal_flag || result.flag;
    const direction = ['critical_low', 'low'].includes(flag) ? 'Low'
      : ['critical_high', 'high'].includes(flag) ? 'High' : '';
    const detail = direction || result.abnormal_flag;
    return (
      <LabWarning critical={critical}>
        {critical ? 'Critical' : 'Abnormal'}{detail && ` · ${detail}`}
      </LabWarning>
    );
  }
  if (result.flag === 'normal') return <span className="text-xs">Normal</span>;
  if (result.flag === 'unassessed' || (result.ordered_definition && !result.flag)) {
    if (result.value == null) return null;
    return <span className="text-xs text-muted-foreground">Not assessed</span>;
  }
  return result.flag ? <span className="text-xs text-muted-foreground">{result.flag}</span> : null;
}

function RecordedLabResult({ result, complete, entryId, sharedTimes = false }) {
  const hasValue = result.value != null;
  const pending = result.status === 'pending' || result.status === 'entered';
  const status = pending ? (result.status === 'pending' ? 'Pending' : 'Awaiting verification') : result.status;
  return (
    <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
      <div className="lab-timeline-report">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <h4 className="font-medium">{result.test_name === '' ? 'Blank text' : result.test_name}</h4>
          {hasValue && (
            <LabReportReadings result={result} entryId={entryId} complete={complete}>
              <span className={cn('font-mono text-lg', (isCritical(result) || isAbnormal(result)) && 'text-destructive')}>
                {result.value} {readingUnit(result.unit)}
              </span>
            </LabReportReadings>
          )}
          <LabFlags result={result} />
          {status && <span className="text-xs font-medium capitalize">{status.replaceAll('_', ' ')}</span>}
          {result.reference_range && <span className="font-mono text-xs text-muted-foreground">Ref: {result.reference_range}</span>}
        </div>
      </div>
      {!sharedTimes && <LabTimes result={result} />}
    </div>
  );
}

export function LabResultContent({ result, entryId }) {
  const [isExpanded, setIsExpanded] = useState(false);
  if (!result) return null;
  if (result.panelReadings?.length) {
    const [first] = result.panelReadings;
    const sharedTimes = result.panelReadings.every(row =>
      row.reported_at === first.reported_at && row.collected_at === first.collected_at && row.ordered_at === first.ordered_at);
    return (
      <section className="lab-timeline-panel" aria-label={result.test_name}>
        <h4>{result.test_name} <span className="text-xs font-normal text-muted-foreground">Panel · {result.panelReadings.length} readings</span></h4>
        <PanelReadings name={result.test_name} rows={result.panelReadings} entryId={entryId ?? first.id}
          renderReading={(row, complete) => (
            <RecordedLabResult key={row.id} result={row} entryId={entryId ?? first.id}
              complete={complete} sharedTimes={!complete && sharedTimes} />
          )} />
        {sharedTimes && <LabTimes result={first} />}
      </section>
    );
  }
  if ((result.ordered_definition || result.test_name || result.value != null) && !result.results) {
    return <RecordedLabResult result={result} entryId={entryId} />;
  }

  const { results_summary: summary, order_number, priority_display } = result;
  const results = Array.isArray(result.results) ? result.results : [];
  // A critical result must stay visible even after several abnormal results.
  const critical = isExpanded ? [] : results.filter(isCritical);
  const abnormal = isExpanded ? [] : results.filter(row => !isCritical(row) && isAbnormal(row));
  const preview = critical.concat(abnormal.slice(0, Math.max(0, 3 - critical.length)));
  const remaining = critical.length + abnormal.length - preview.length;

  return (
    <div className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center gap-2 empty:hidden">
        {order_number && <span className="font-mono text-xs text-muted-foreground">{order_number}</span>}
        {priority_display && priority_display !== 'Routine' && (
          <LabWarning critical>{priority_display.toUpperCase()}</LabWarning>
        )}
        {summary?.critical > 0 && <LabWarning critical>{summary.critical} critical</LabWarning>}
        {summary?.abnormal > 0 && <LabWarning>{summary.abnormal} abnormal</LabWarning>}
        {summary?.normal > 0 && <span className="text-xs text-muted-foreground">{summary.normal} normal</span>}
      </div>
      {preview.map((row, index) => (
        <div key={row.id || row.test_id || `result-${index}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
          <span>{row.test_name}</span>
          <span className="font-mono font-medium">{row.value} {row.unit}</span>
          <LabFlags result={row} />
        </div>
      ))}
      {remaining > 0 && <p className="text-xs text-muted-foreground">{remaining} more abnormal</p>}
      {isExpanded && results.length > 0 && (
        <div className="overflow-x-auto">
          <table aria-label="Lab results" className="w-full text-sm">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="py-2 pr-2 text-left">Test</th>
                <th scope="col" className="p-2 text-right">Value</th>
                <th scope="col" className="p-2 text-right">Reference range</th>
                <th scope="col" className="py-2 pl-2 text-center">Flag</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {results.map((row, index) => (
                <tr key={row.id || row.test_id || `result-${index}`}>
                  <th scope="row" className="py-2 pr-2 text-left font-medium">
                    {row.test_name}
                    {row.test_full_name && row.test_full_name !== row.test_name && (
                      <span className="block text-xs font-normal text-muted-foreground">{row.test_full_name}</span>
                    )}
                  </th>
                  <td className={cn('whitespace-nowrap p-2 text-right font-mono', isCritical(row) && 'font-semibold text-destructive')}>
                    {row.value} {row.unit}
                  </td>
                  <td className="p-2 text-right font-mono text-xs text-muted-foreground">{row.reference_range || '—'}</td>
                  <td className="py-2 pl-2 text-center"><LabFlags result={row} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {results.length > 0 && (
        <button
          type="button"
          onClick={() => setIsExpanded(!isExpanded)}
          aria-expanded={isExpanded}
          className="flex min-h-8 items-center gap-1 text-sm text-primary hover:underline pointer-coarse:min-h-10"
        >
          {isExpanded ? <ChevronUp aria-hidden="true" className="size-4" /> : <ChevronDown aria-hidden="true" className="size-4" />}
          {isExpanded ? 'Hide details' : `View all ${results.length} results`}
        </button>
      )}
    </div>
  );
}
