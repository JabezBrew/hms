import { PanelReadings } from './LabReportReadings';
import { labSummaryTime } from '@/features/patients/chronicle/labSummaryTime';
import './LabSummaryGroups.css';

// A shared test is one reading. Keep its exact recorded membership, even if the
// current catalogue has changed or a second order used the same panel.
function groupReadings(results) {
  const groups = new Map();
  for (const result of results) {
    const panels = result.panels || [];
    const canGroup = result.order_id && panels.length && panels.every(panel => panel.id);
    const key = canGroup
      ? JSON.stringify([result.order_id, ...panels.map(panel => panel.id).sort()])
      : JSON.stringify(['single', result.id ?? groups.size, null]);
    if (!groups.has(key)) groups.set(key, { key, panels, rows: [] });
    groups.get(key).rows.push(result);
  }
  return Array.from(groups.values());
}

function commonDay(rows) {
  const times = rows.map(labSummaryTime);
  if (!times.every(instant => instant && Number.isFinite(Date.parse(instant)))) return null;
  const first = new Date(times[0]);
  return times.every(instant => new Date(instant).toDateString() === first.toDateString())
    ? first.toLocaleDateString(undefined, { dateStyle: 'medium' }) : null;
}

export function LabSummaryGroups({ results, renderReading }) {
  return (
    <ul className="chart-labs">
      {groupReadings(results).map(({ key, panels, rows }) => {
        if (!panels.length) return <li key={key}>{renderReading(rows[0], false)}</li>;
        const day = commonDay(rows);
        const name = panels.map(panel => panel.name || 'Unnamed panel').join(' · ');
        return (
          <li key={key} className="lab-summary-panel">
            <section aria-label={name}>
              <header>
                <h4>{name}</h4>
                <div>
                  <span>{panels.length > 1 ? 'Shared across panels' : 'Panel'} · {rows.length > 4 ? `${rows.length} readings` : `${rows.length} shown`}</span>
                  {day && <span>{day}</span>}
                </div>
              </header>
              <PanelReadings name={name} entryId={rows[0].id} rows={rows}
                renderReading={(row, complete) => renderReading(row, !complete && Boolean(day), complete)} />
            </section>
          </li>
        );
      })}
    </ul>
  );
}
