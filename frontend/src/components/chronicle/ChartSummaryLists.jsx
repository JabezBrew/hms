import { useState } from 'react';
import { readingUnit } from './labReportRows';
import { LabReportReadings } from './LabReportReadings';
import { LabSummaryGroups } from './LabSummaryGroups';
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.js';
import History from 'lucide-react/dist/esm/icons/history.js';
import { labSummaryTime } from '@/features/patients/chronicle/labSummaryTime';

function SummaryHeading({ title, count, total = count, onHistory }) {
  return (
    <header className="chart-summary-heading">
      <h3>{title}</h3>
      <span className="text-xs text-muted-foreground">{total > count ? count + ' of ' + total : total}</span>
      {onHistory && count > 0 && (
        <button type="button" className="chart-history" aria-label={title + ' history'} onClick={onHistory}><History size={13} aria-hidden="true" />History</button>
      )}
    </header>
  );
}

export function ActiveRegimens({ medications, onHistory }) {
  return (
    <section>
      <SummaryHeading title="Active Medications" count={medications.length} total={medications[0]?.regimen_total} onHistory={onHistory} />
      {medications.length === 0 && <p className="text-sm text-muted-foreground">No active medications</p>}
      <ul>
        {medications.map(med => (
          <li key={med.id} className="text-sm">
            <div className="chart-pair">
              <span className="font-medium">{med.medication_name || med.name}</span>
              <span className="chart-value">{med.dose}</span>
            </div>
            <div className="text-xs text-muted-foreground">{[med.route, med.frequency].filter(Boolean).join(' · ')}</div>
            {med.prn_policy && <div className="text-xs">As needed for {med.prn_policy.indication} · minimum {med.prn_policy.minimum_interval_hours} h apart · max {med.prn_policy.maximum_doses_per_24_hours} doses per 24 h</div>}
            {(med.order_count > 1 || med.possible_overlap) && (
              <div className="chart-order-warning">
                {med.order_count > 1 && <span>{med.order_count} active orders</span>}
                {med.possible_overlap && <span className="text-destructive">Possible overlap</span>}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function ResultStatus({ result, precise = false, hideDate = false }) {
  const when = labSummaryTime(result);
  const label = result.verified_at && result.status === 'corrected' ? 'Corrected'
    : result.verified_at && result.status === 'verified' ? 'Verified' : 'Unverified';
  const date = when && new Date(when);
  return (
    <span className="chart-lab-status">
      {result.is_critical ? <strong className="text-destructive">Critical</strong>
        : result.is_abnormal && <strong className="text-destructive">{result.abnormal_direction || 'Abnormal'}</strong>}
      <span className={label !== 'Verified' ? 'font-semibold text-foreground' : undefined}>{label}</span>
      {date && !hideDate && <time dateTime={when} title={date.toLocaleString()}>{date.toLocaleString(undefined, {
        dateStyle: 'medium', ...(precise && { timeStyle: 'short' }),
      })}</time>}
    </span>
  );
}

function Reading({ result }) {
  return <span className="chart-value">{result.value === '' ? 'Blank text' : result.value}{readingUnit(result.unit) && <small> {result.unit}</small>}</span>;
}

// Only compare numeric observations with the same recorded definition and unit.
// Use actual time spacing and leave interpretation to the clinician.
function MiniTrend({ result }) {
  const points = [result, ...(result.previous || [])].reverse();
  const definition = result.ordered_definition;
  if (points.length < 2 || !result.unit || definition?.state !== 'captured') return null;
  const times = points.map(point => Date.parse(labSummaryTime(point)));
  const values = points.map(point => Number(point.value));
  if (points.some((point, i) => point.unit !== result.unit || point.ordered_definition?.state !== 'captured'
    || point.ordered_definition?.catalog_version !== definition.catalog_version
    || point.ordered_definition?.code !== definition.code
    || point.ordered_definition?.specimen_type !== definition.specimen_type
    || !point.verified_at || !['corrected', 'verified'].includes(point.status)
    || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(point.value)
    || !Number.isFinite(values[i]) || !Number.isFinite(times[i]) || (i > 0 && times[i] <= times[i - 1]))) return null;
  const low = Math.min(...values);
  const range = Math.max(...values) - low;
  if (!Number.isFinite(range)) return null;
  const coords = values.map((v, i) => [
    3 + 46 * (times[i] - times[0]) / (times.at(-1) - times[0]),
    range ? 15 - 12 * ((v - low) / range) : 9,
  ]);
  return (
    <svg aria-hidden="true" width="52" height="18" viewBox="0 0 52 18" className="text-primary">
      <polyline fill="none" stroke="currentColor" strokeWidth="1.5" points={coords.map(pair => pair.join(',')).join(' ')} />
      {coords.map(([x, y]) => <circle key={x} cx={x} cy={y} r="2" fill="currentColor" />)}
    </svg>
  );
}

function Investigation({ result, sharedDate, complete }) {
  const [expanded, setExpanded] = useState(false);
  const previous = result.previous || [];
  const name = result.name || 'Blank text';
  const flag = result.is_critical ? 'critical' : result.is_abnormal ? 'abnormal' : undefined;
  return (
    <div className="chart-lab-row lab-static" data-flag={flag}>
      <div className="chart-lab-body">
        <div className="chart-pair">
          <span className="chart-item-name">{name}</span>
          <LabReportReadings result={result} complete={complete}><Reading result={result} /></LabReportReadings>
        </div>
        {(!sharedDate || flag || previous.length || result.status !== 'verified' || !result.verified_at) ? (
          <div className="chart-pair chart-lab-meta">
            <ResultStatus result={result} quietVerified hideDate={sharedDate} />
            {previous.length > 0 && (
              <button type="button" className="lab-prior-toggle" aria-expanded={expanded}
                aria-label={name + ' · ' + previous.length + ' prior'} onClick={() => setExpanded(value => !value)}>
                <MiniTrend result={result} />
                {previous.length} prior
                <ChevronRight size={13} aria-hidden="true" />
              </button>
            )}
          </div>
        ) : <span className="sr-only">Verified</span>}
        {expanded && previous.length > 0 && (
          <div className="lab-prior-results">
            <ol>
              {previous.map((point, index) => (
                <li key={point.id || labSummaryTime(point) + '-' + index}>
                  <ResultStatus result={point} precise />
                  <LabReportReadings result={point} fallbackName={name} complete={complete}><Reading result={point} /></LabReportReadings>
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </div>
  );
}

export function LatestInvestigations({ results, onHistory }) {
  return (
    <section>
      <SummaryHeading title="Recent Labs" count={results.length} total={results[0]?.investigation_total} onHistory={onHistory} />
      {results.length === 0 && <p className="text-sm text-muted-foreground">No recent labs recorded.</p>}
      <LabSummaryGroups results={results} renderReading={(result, sharedDate, complete) => (
        <Investigation key={result.id} result={result} sharedDate={sharedDate} complete={complete} />
      )} />
    </section>
  );
}
