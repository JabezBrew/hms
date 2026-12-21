import { useState } from 'react';
import { VirtualizedList } from '@/components/ui/VirtualizedList';
import { LabWindowAction } from './LabWindowAction';
import { labSummaryTime } from '@/features/patients/chronicle/labSummaryTime';
import { reportRows, readingUnit } from './labReportRows';
import './LabReportReadings.css';

const previewSize = 4;

// A panel can contain individually flagged results. Never put a warning,
// correction or pending result behind a disclosure.
function preview(rows) {
  return rows.filter((row, index) => index < previewSize || row.is_abnormal || row.is_critical
    || (row.flag && !['normal', 'unassessed'].includes(row.flag))
    || (row.status && row.status !== 'verified'));
}

function rowLabel(row) {
  return row.test_name || row.name || '';
}

function rowKey(row) {
  return row.id ?? row.name;
}

function PanelContents({ rows, renderReading, unit }) {
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const matches = query ? rows.filter(row => rowLabel(row).toLowerCase().includes(query)) : rows;
  return (
    <div className="lab-full-readings">
      {rows.length > 14 && (
        <div className="lab-panel-filter">
          <input type="search" placeholder="Find a reading" aria-label="Find a reading" value={search}
            onChange={event => setSearch(event.target.value)} />
          <span role="status">{matches.length} of {rows.length}</span>
        </div>
      )}
      {unit && <span className="lab-report-unit">Report unit: {unit}</span>}
      {matches.length ? (
        <VirtualizedList key={query} items={matches} getItemKey={rowKey} useWindow={false}
          threshold={60} estimateSize={36} height={450} gap={0}
          className="lab-panel-list" containerClassName="lab-panel-scroller"
          renderItem={row => renderReading(row, true)} />
      ) : <p className="py-4 text-sm">No matching readings.</p>}
    </div>
  );
}

function FullPanel({ name, entryId, rows, description, renderReading, unit }) {
  return (
    <LabWindowAction className="lab-full-panel" title={name} kind="lab-panel" entryId={entryId}
      label={`View all ${rows.length} readings for ${name}`} trigger={`View all ${rows.length} readings`}
      description={description}>
      <PanelContents rows={rows} renderReading={renderReading} unit={unit} />
    </LabWindowAction>
  );
}

export function PanelReadings({ name, rows, entryId, renderReading }) {
  const shown = preview(rows);
  return (
    <>
      {shown.map(row => renderReading(row, false))}
      {shown.length < rows.length && (
        <FullPanel name={name} entryId={entryId} rows={rows} renderReading={renderReading} />
      )}
    </>
  );
}

function renderComponent(row) {
  return (
    <span key={row.name} className="lab-report-reading">
      <span>{row.name}</span>{' '}<strong>{row.value}</strong>
    </span>
  );
}

function Readings({ rows, unit }) {
  return (
    <span className="lab-report-readings">
      {rows.map(renderComponent)}
      {unit && <span className="lab-report-unit">Report unit: {unit}</span>}
    </span>
  );
}

function reportContext(result) {
  const stamp = labSummaryTime(result);
  const date = stamp && Number.isFinite(Date.parse(stamp))
    ? new Date(stamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : null;
  const warning = result.is_critical || result.flag?.startsWith('critical') ? 'Critical'
    : result.is_abnormal || ['high', 'low', 'abnormal'].includes(result.flag) ? 'Abnormal' : null;
  const status = result.status?.replace(/^./, letter => letter.toUpperCase());
  return [warning, status, date].filter(Boolean).join(' · ');
}

export function LabReportReadings({ result, entryId, complete, fallbackName, children }) {
  const rows = reportRows(result.value);
  if (!rows) return children;
  const unit = readingUnit(result.unit);
  if (complete || rows.length <= previewSize) return <Readings rows={rows} unit={unit} />;
  return (
    <span className="lab-report-preview">
      <Readings rows={rows.slice(0, previewSize)} unit={unit} />
      <FullPanel name={result.test_name || result.name || fallbackName || 'Lab panel'} entryId={entryId ?? result.id}
        rows={rows} unit={unit} description={reportContext(result)} renderReading={renderComponent} />
    </span>
  );
}
