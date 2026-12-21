import { reportRows } from './labReportRows';
import './LabReportReadings.css';

export function LabReportReadings({ result, children }) {
  const rows = reportRows(result.value);
  if (!rows) return children;
  return (
    <span className="lab-report-readings">
      {rows.map(row => (
        <span key={row.name} className="lab-report-reading">
          <span>{row.name}</span>{' '}<strong>{row.value}</strong>
        </span>
      ))}
      {result.unit && <span className="lab-report-unit">Report unit: {result.unit}</span>}
    </span>
  );
}
