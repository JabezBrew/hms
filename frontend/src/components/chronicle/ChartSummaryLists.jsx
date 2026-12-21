import { readingUnit } from './labReportRows';
import { LabReportReadings } from './LabReportReadings';
import { LabSummaryGroups } from './LabSummaryGroups';
import { useState } from 'react';
import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.js';
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.js';
import History from 'lucide-react/dist/esm/icons/history.js';
import Plus from 'lucide-react/dist/esm/icons/plus.js';
import { labSummaryTime } from '@/features/patients/chronicle/labSummaryTime';
import { cn } from '@/lib/utils';

export function SummarySection({
  title,
  count,
  total = count,
  defaultOpen = true,
  onHistory,
  onAdd,
  addLabel,
  extraAction,
  emptyText,
  children,
}) {
  const [open, setOpen] = useState(defaultOpen);
  const isEmpty = count === 0;
  const countLabel = typeof count === 'number'
    ? (typeof total === 'number' && total > count ? `${count} of ${total}` : String(total ?? count))
    : null;

  return (
    <section className="chart-section" data-empty={isEmpty || undefined}>
      <header className="chart-summary-heading">
        <h3 className="chart-section-title">
          {isEmpty ? (
            <span className="chart-section-static">
              <span>{title}</span>
              {countLabel !== null && <span className="chart-section-count">{countLabel}</span>}
            </span>
          ) : (
            <button
              type="button"
              className="chart-section-toggle"
              aria-expanded={open}
              onClick={() => setOpen(value => !value)}
            >
              <ChevronRight size={14} className="chart-section-chevron" aria-hidden="true" />
              <span>{title}</span>
              {countLabel !== null && <span className="chart-section-count">{countLabel}</span>}
            </button>
          )}
        </h3>
        <div className="chart-section-actions">
          {extraAction}
          {onAdd && (
            <button
              type="button"
              className="chart-section-add"
              aria-label={addLabel || `Add ${title.toLowerCase()}`}
              title={addLabel || `Add ${title.toLowerCase()}`}
              onClick={onAdd}
            >
              <Plus size={14} aria-hidden="true" />
            </button>
          )}
          {onHistory && count > 0 && (
            <button
              type="button"
              className="chart-history"
              aria-label={`${title} history`}
              title={`Filter timeline to ${title.toLowerCase()}`}
              onClick={onHistory}
            >
              <History size={13} aria-hidden="true" />
              <span className="chart-history-label">History</span>
            </button>
          )}
        </div>
      </header>
      {isEmpty ? (
        emptyText && <p className="chart-empty-text">{emptyText}</p>
      ) : (
        open && <div className="chart-section-body">{children}</div>
      )}
    </section>
  );
}

function getProblemSeverityTone(severity) {
  if (severity === 'critical' || severity === 'high') return 'critical';
  if (severity === 'medium' || severity === 'moderate') return 'moderate';
  return null;
}

function describeProblemMeta(problem) {
  return [
    problem.status && problem.status !== 'active' && problem.status,
    problem.is_primary && 'Primary',
    problem.is_chronic && 'Chronic',
    problem.severity && `${problem.severity} severity`,
    problem.duration,
    problem.onset_date && `Onset ${problem.onset_date}`,
  ].filter(Boolean).join(' · ');
}

export function CompactProblemsList({ problems = [], onHistory }) {
  const title = problems.some(problem => problem.status && problem.status !== 'active')
    ? 'Problems'
    : 'Active Problems';

  return (
    <SummarySection
      title={title}
      count={problems.length}
      onHistory={onHistory}
      emptyText="No active problems"
    >
      <ul className="chart-list chart-problems">
        {problems.map(problem => {
          const tone = getProblemSeverityTone(problem.severity);
          const description = describeProblemMeta(problem);
          return (
            <li key={problem.id || problem.name} className="chart-problem-row" data-severity={tone || undefined}>
              <div className="chart-problem-main">
                {tone === 'critical' ? (
                  <AlertTriangle size={14} className="shrink-0 self-center text-destructive" aria-hidden="true" />
                ) : tone && <span className="chart-severity-dot" aria-hidden="true" />}
                <span className="chart-item-name">{problem.name}</span>
              </div>
              {description && <p className="chart-item-meta">{description}</p>}
            </li>
          );
        })}
      </ul>
    </SummarySection>
  );
}

export function ActiveRegimens({ medications, onHistory, onAdd }) {
  return (
    <SummarySection
      title="Active Medications"
      count={medications.length}
      total={medications[0]?.regimen_total}
      onHistory={onHistory}
      onAdd={onAdd}
      addLabel="Prescribe medication"
      emptyText="No active medications"
    >
      <ul className="chart-list chart-meds">
        {medications.map(med => {
          const schedule = [med.route, med.frequency].filter(Boolean).join(' · ');
          const hasWarning = med.order_count > 1 || med.possible_overlap;
          return (
            <li key={med.id} className="chart-med-row" data-warning={med.possible_overlap ? 'overlap' : undefined}>
              <div className="chart-pair">
                <span className="chart-item-name">{med.medication_name || med.name}</span>
                {med.dose && <span className="chart-value">{med.dose}</span>}
              </div>
              {schedule && <div className="chart-item-meta">{schedule}</div>}
              {med.prn_policy && (
                <div className="chart-med-prn">
                  As needed for {med.prn_policy.indication} · minimum {med.prn_policy.minimum_interval_hours} h apart · max {med.prn_policy.maximum_doses_per_24_hours} doses per 24 h
                </div>
              )}
              {hasWarning && (
                <div className="chart-order-warning">
                  {med.order_count > 1 && <span className="chart-warning-note">{med.order_count} active orders</span>}
                  {med.possible_overlap && <span className="chart-flag chart-flag--critical">
                    <AlertTriangle size={13} className="shrink-0" aria-hidden="true" />
                    Possible overlap
                  </span>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </SummarySection>
  );
}

function formatLabDate(date, precise) {
  return date.toLocaleString(undefined, {
    dateStyle: 'medium',
    ...(precise && { timeStyle: 'short' }),
  });
}

function formatAbnormalLabel(direction) {
  if (!direction) return 'Abnormal';
  const normalized = String(direction).toLowerCase();
  if (normalized.includes('high')) return `${direction} ↑`;
  if (normalized.includes('low')) return `${direction} ↓`;
  return direction;
}

export function ObservationFlag({ result }) {
  if (!result.is_critical && !result.is_abnormal) return null;
  return (
    <strong className={cn('chart-flag', result.is_critical ? 'chart-flag--critical' : 'chart-flag--abnormal')}>
      <AlertTriangle size={13} className="shrink-0" aria-hidden="true" />
      {result.is_critical ? 'Critical' : formatAbnormalLabel(result.abnormal_direction)}
    </strong>
  );
}

function ResultStatus({ result, precise = false, quietVerified = false, hideDate = false }) {
  const when = labSummaryTime(result);
  const label = result.verified_at && result.status === 'corrected' ? 'Corrected'
    : result.verified_at && result.status === 'verified' ? 'Verified' : 'Unverified';
  const date = when && new Date(when);
  const showStatusBadge = !quietVerified || label !== 'Verified';

  return (
    <span className="chart-lab-status">
      <ObservationFlag result={result} />
      {showStatusBadge ? (
        <span
          className={cn(
            label === 'Unverified' && 'chart-status-tag chart-status-tag--unverified',
            label === 'Corrected' && 'chart-status-tag chart-status-tag--corrected',
          )}
        >
          {label}
        </span>
      ) : (
        <span className="sr-only">Verified</span>
      )}
      {date && !hideDate && (
        <time dateTime={when} title={date.toLocaleString()}>
          {formatLabDate(date, precise)}
        </time>
      )}
    </span>
  );
}

function Reading({ result, className }) {
  const tone = result.is_critical ? 'critical' : result.is_abnormal ? 'abnormal' : undefined;
  return (
    <span className={cn('chart-value', className)} data-tone={tone}>
      {result.value === '' ? 'Blank text' : result.value}
      {readingUnit(result.unit) && <small> {result.unit}</small>}
    </span>
  );
}

// Only compare numeric observations with the same recorded definition and unit.
// Use actual time spacing and leave interpretation to the clinician.
function comparableTrendSeries(result) {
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
  const high = Math.max(...values);
  const range = high - low;
  if (!Number.isFinite(range)) return null;
  return { points, times, values, low, high, range };
}

function formatNumericDelta(latestRaw, priorRaw, unit) {
  // The comparable series has validated plain decimals. Keep their precision
  // and strip only fractional padding so that +10 never displays as +1.
  const readings = [latestRaw, priorRaw].map(value => String(value).split('.'));
  const decimals = Math.max(...readings.map(([, fraction = '']) => fraction.length));
  const [latest, prior] = readings.map(([whole, fraction = '']) =>
    BigInt(whole + fraction.padEnd(decimals, '0')));
  const diff = latest - prior;
  if (diff === 0n) return 'No change';
  const sign = diff > 0n ? '+' : '−';
  const digits = String(diff > 0n ? diff : -diff).padStart(decimals + 1, '0');
  const fraction = decimals ? digits.slice(-decimals).replace(/0+$/, '') : '';
  const formatted = digits.slice(0, digits.length - decimals) + (fraction ? `.${fraction}` : '');
  return `${sign}${formatted}${unit ? ` ${unit}` : ''}`;
}

function MiniTrend({ result, series }) {
  const data = series ?? comparableTrendSeries(result);
  if (!data) return null;
  const { times, values, low, range } = data;
  const span = times.at(-1) - times[0];
  const coords = values.map((v, i) => [
    3 + 46 * (times[i] - times[0]) / span,
    range ? 14.5 - 11 * ((v - low) / range) : 9,
  ]);
  const toneClass = result.is_critical
    ? 'text-destructive'
    : result.is_abnormal
      ? 'text-[var(--chronicle-amber-foreground)]'
      : 'text-primary';

  return (
    <svg aria-hidden="true" width="52" height="18" viewBox="0 0 52 18" className={cn('chart-mini-trend', toneClass)}>
      <polyline
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={coords.map(pair => pair.join(',')).join(' ')}
      />
      {coords.map(([x, y], index) => (
        <circle
          key={`${x}-${index}`}
          cx={x}
          cy={y}
          r={index === coords.length - 1 ? 2.4 : 1.6}
          fill="currentColor"
          opacity={index === coords.length - 1 ? 1 : 0.65}
        />
      ))}
    </svg>
  );
}

function PriorTrendChart({ result, series }) {
  if (!series) return null;
  const { points, times, values, low, high, range } = series;
  const span = times.at(-1) - times[0];
  const width = 264;
  const height = 52;
  const padX = 8;
  const padY = 8;
  const coords = values.map((v, i) => [
    padX + (width - padX * 2) * (times[i] - times[0]) / span,
    range ? (height - padY) - (height - padY * 2) * ((v - low) / range) : height / 2,
  ]);
  const firstDate = new Date(labSummaryTime(points[0]));
  const lastDate = new Date(labSummaryTime(points.at(-1)));
  const toneClass = result.is_critical
    ? 'text-destructive'
    : result.is_abnormal
      ? 'text-[var(--chronicle-amber-foreground)]'
      : 'text-primary';

  return (
    <div className="chart-popover-trend">
      <div className="chart-popover-trend-range">
        <span>{low}{result.unit ? ` ${result.unit}` : ''}</span>
        <span>{high}{result.unit ? ` ${result.unit}` : ''}</span>
      </div>
      <svg aria-hidden="true" viewBox={`0 0 ${width} ${height}`} className={cn('chart-popover-trend-svg', toneClass)}>
        <line x1={padX} y1={padY} x2={width - padX} y2={padY} stroke="var(--border)" strokeDasharray="2 3" strokeWidth="1" />
        <line x1={padX} y1={height - padY} x2={width - padX} y2={height - padY} stroke="var(--border)" strokeDasharray="2 3" strokeWidth="1" />
        <polyline
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={coords.map(pair => pair.join(',')).join(' ')}
        />
        {coords.map(([x, y], index) => (
          <circle
            key={`${x}-${index}`}
            cx={x}
            cy={y}
            r={index === coords.length - 1 ? 3.5 : 2.5}
            fill={index === coords.length - 1 ? 'currentColor' : 'var(--popover)'}
            stroke="currentColor"
            strokeWidth="1.75"
          />
        ))}
      </svg>
      <div className="chart-popover-trend-dates">
        <span>{formatLabDate(firstDate, false)}</span>
        <span>{formatLabDate(lastDate, false)}</span>
      </div>
    </div>
  );
}

function Investigation({ result, sharedDate, complete }) {
  const [expanded, setExpanded] = useState(false);
  const previous = result.previous || [];
  const name = result.name || 'Blank text';
  const series = comparableTrendSeries(result);
  const delta = series ? formatNumericDelta(result.value, previous[0].value, result.unit) : null;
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
                <MiniTrend result={result} series={series} />
                {previous.length} prior
                <ChevronRight size={13} aria-hidden="true" />
              </button>
            )}
          </div>
        ) : <span className="sr-only">Verified</span>}
        {expanded && previous.length > 0 && (
          <div className="lab-prior-results">
            {delta && <span className="chart-popover-delta">{delta} vs prior</span>}
            <PriorTrendChart result={result} series={series} />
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

export function LatestInvestigations({ results, onHistory, onAdd }) {
  return (
    <SummarySection
      title="Recent Labs"
      count={results.length}
      total={results[0]?.investigation_total}
      onHistory={onHistory}
      onAdd={onAdd}
      addLabel="Order labs"
      emptyText="No recent labs recorded."
    >
      <LabSummaryGroups results={results} renderReading={(result, sharedDate, complete) => (
        <Investigation key={result.id} result={result} sharedDate={sharedDate} complete={complete} />
      )} />
    </SummarySection>
  );
}
