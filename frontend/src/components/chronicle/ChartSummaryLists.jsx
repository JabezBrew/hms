import { OrderedDefinitionDetails } from '@/features/laboratory/ordered-definition/components/OrderedDefinitionDetails';
import { labSummaryTime } from '@/features/patients/chronicle/labSummaryTime';

function SummaryHeading({ title, count, total = count, onHistory }) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-1">
      <h3>{title}</h3>
      <span className="text-xs text-muted-foreground">{total > count ? count + ' of ' + total : total}</span>
      {onHistory && count > 0 && (
        <button type="button" className="text-xs text-primary hover:underline" aria-label={title + ' history'} onClick={onHistory}>History</button>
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
            <span className="font-medium">{med.medication_name || med.name}</span>{' '}
            {[med.dose, med.route, med.frequency].filter(Boolean).join(' · ')}
            {med.prn_policy && <div className="text-xs">As needed for {med.prn_policy.indication} · minimum {med.prn_policy.minimum_interval_hours} h apart · max {med.prn_policy.maximum_doses_per_24_hours} doses per 24 h</div>}
            {(med.order_count > 1 || med.possible_overlap) && (
              <div className="text-xs font-medium">
                {med.order_count > 1 && <span>{med.order_count} active orders </span>}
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

function Observation({ result, name }) {
  const when = labSummaryTime(result);
  const label = result.verified_at && result.status === 'corrected' ? 'Corrected'
    : result.verified_at && result.status === 'verified' ? 'Verified' : 'Unverified';
  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
        {name && <span className="font-medium">{name}</span>}
        <span className="font-mono">{result.value}{result.unit && ' ' + result.unit}</span>
        {result.is_critical ? <strong className="text-destructive">Critical</strong>
          : result.is_abnormal && <strong className="text-destructive">{result.abnormal_direction || 'Abnormal'}</strong>}
      </div>
      <p className="text-xs text-muted-foreground">
        {label}{when && <> · <time dateTime={when}>{new Date(when).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</time></>}
      </p>
    </>
  );
}

function Investigation({ result }) {
  const previous = result.previous || [];
  return (
    <div className="py-1">
      <Observation result={result} name={result.name || 'Blank text'} />
      {previous.length > 0 && (
        <details className="mt-1 text-xs">
          <summary className="cursor-pointer text-primary">Trend · {previous.length} previous</summary>
          <ol className="divide-y">
            {previous.map((point, i) => (
              <li key={i} className="py-1">
                {point.ordered_definition?.name && point.ordered_definition.name !== result.name && <p>{point.ordered_definition.name}</p>}
                <Observation result={point} />
                <OrderedDefinitionDetails compact definition={point.ordered_definition} />
              </li>
            ))}
          </ol>
        </details>
      )}
      <OrderedDefinitionDetails compact definition={result.ordered_definition} currentLabel={result.name} />
    </div>
  );
}

export function LatestInvestigations({ results, onHistory }) {
  return (
    <section>
      <SummaryHeading title="Recent Labs" count={results.length} total={results[0]?.investigation_total} onHistory={onHistory} />
      {results.length === 0 && <p className="text-sm text-muted-foreground">No recent labs recorded.</p>}
      <ul>
        {panelsByOrder(results).map(group => (
          <li key={group.key}>
            {group.panels.length > 0 && <h4 className="text-xs font-semibold text-primary">{group.panels.map(panel => panel.name).join(' · ')}</h4>}
            {group.rows.map(result => <Investigation key={result.id} result={result} />)}
          </li>
        ))}
      </ul>
    </section>
  );
}
