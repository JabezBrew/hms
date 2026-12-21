import { useIsMobile } from '@/hooks/use-mobile';
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.js';
import History from 'lucide-react/dist/esm/icons/history.js';
import X from 'lucide-react/dist/esm/icons/x.js';
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover';
import { Close } from '@radix-ui/react-popover';
import { OrderedDefinitionDetails } from '@/features/laboratory/ordered-definition/components/OrderedDefinitionDetails';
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

function panelsByOrder(results) {
  const groups = new Map();
  for (const result of results) {
    // Multiple panels can share a test. Keep its value unique and retain all
    // captured panel names. Never infer membership from today's catalogue.
    const panels = result.panels || [];
    const key = panels.length ? JSON.stringify([result.order_id, ...panels.map(panel => panel.id)]) : result.id;
    if (!groups.has(key)) groups.set(key, { key, panels, rows: [] });
    groups.get(key).rows.push(result);
  }
  return Array.from(groups.values());
}

function ResultStatus({ result, precise = false }) {
  const when = labSummaryTime(result);
  const label = result.verified_at && result.status === 'corrected' ? 'Corrected'
    : result.verified_at && result.status === 'verified' ? 'Verified' : 'Unverified';
  const date = when && new Date(when);
  return (
    <span className="chart-lab-status">
      {result.is_critical ? <strong className="text-destructive">Critical</strong>
        : result.is_abnormal && <strong className="text-destructive">{result.abnormal_direction || 'Abnormal'}</strong>}
      <span className={label !== 'Verified' ? 'font-semibold text-foreground' : undefined}>{label}</span>
      {date && <time dateTime={when} title={date.toLocaleString()}>{date.toLocaleString(undefined, {
        dateStyle: 'medium', ...(precise && { timeStyle: 'short' }),
      })}</time>}
    </span>
  );
}

function Reading({ result }) {
  return <span className="chart-value">{result.value === '' ? 'Blank text' : result.value}{result.unit && <small> {result.unit}</small>}</span>;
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

function ObservationRow({ point, name, latest, single }) {
  const definition = point.ordered_definition;
  const label = latest ? 'Latest' : definition?.name && definition.name !== name ? definition.name : 'Previous';
  const observation = (
    <span className="chart-observation">
      <span className="chart-pair"><span>{label}</span><Reading result={point} /></span>
      <ResultStatus result={point} precise />
    </span>
  );
  if (definition?.state !== 'captured') return (
    <>
      {observation}
      <OrderedDefinitionDetails compact definition={definition} currentLabel={latest ? name : null} />
    </>
  );
  return (
    <OrderedDefinitionDetails compact definition={definition} openInitially={single}>
      {observation}
      <span className="sr-only">Order details</span>
      <ChevronRight size={14} aria-hidden="true" />
    </OrderedDefinitionDetails>
  );
}

function Investigation({ result, side }) {
  const previous = result.previous || [];
  const name = result.name || 'Blank text';
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className="chart-lab-row">
          <span className="chart-pair"><span>{name}</span><Reading result={result} /></span>
          <span className="chart-pair">
            <ResultStatus result={result} />
            <MiniTrend result={result} />
          </span>
          <span className="sr-only">{previous.length ? 'Trend and order details' : 'Order details'}</span>
          <ChevronRight size={14} aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent side={side} align="start" collisionPadding={{ top: 12, right: 12, bottom: 96, left: 12 }} className="chart-lab-popover" aria-label={name}>
        <header>
          <h4>{name}</h4>
          <Close aria-label="Close lab details"><X size={16} aria-hidden="true" /></Close>
        </header>
        <ol>
          {[result, ...previous].map((point, index) => (
            <li key={labSummaryTime(point) + '-' + index}>
              <ObservationRow point={point} name={name} latest={index === 0} single={!previous.length} />
            </li>
          ))}
        </ol>
      </PopoverContent>
    </Popover>
  );
}

export function LatestInvestigations({ results, onHistory }) {
  const narrow = useIsMobile('(width < 64rem)');
  return (
    <section>
      <SummaryHeading title="Recent Labs" count={results.length} total={results[0]?.investigation_total} onHistory={onHistory} />
      {results.length === 0 && <p className="text-sm text-muted-foreground">No recent labs recorded.</p>}
      <ul className="chart-labs">
        {panelsByOrder(results).map(group => (
          <li key={group.key}>
            {group.panels.length > 0 && <h4 className="text-xs font-semibold text-primary">{group.panels.map(panel => panel.name).join(' · ')}</h4>}
            {group.rows.map(result => <Investigation key={result.id} result={result} side={narrow ? 'bottom' : 'right'} />)}
          </li>
        ))}
      </ul>
    </section>
  );
}
