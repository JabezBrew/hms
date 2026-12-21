import './LabReportReadings.css';

// Some laboratories send one report as a single text value. Format only
// complete, labelled readings. Never create observations, thresholds or units.
const reading = /^([\p{L}][\p{L}\d /()+.%-]{0,55}?)(?:\s*[:=]\s*|\s+)(.+)$/u;
const numeric = /^(?:[<>≤≥]=?\s*)?[+-]?(?:\d+(?:\.\d+)?|\.\d+)\s*(?:%|fL|pg|(?:[mkµμnu]?mol|[mkµμn]?g|[mi]?u|IU|mEq)\/(?:dL|mL|L)|[×x]?10(?:\^\d{1,2}|[⁰¹²³⁴⁵⁶⁷⁸⁹]{1,2})\/L)$/iu;
const qualitative = /^(?:negative|positive|trace|\d\+)$/i;

function reportRows(value) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  const parts = value.trim().split(/[,;]|\r?\n/);
  if (parts.length < 2 || parts.length > 48) return null;
  const rows = [];
  const seen = new Set();
  for (const part of parts) {
    if (part.length > 128) return null;
    const match = reading.exec(part.trim());
    if (!match || (!numeric.test(match[2]) && !qualitative.test(match[2])) || seen.has(match[1].toLowerCase())) return null;
    seen.add(match[1].toLowerCase());
    rows.push({ name: match[1], value: match[2] });
  }
  return rows;
}

export function LabReportReadings({ result, detail, children }) {
  if (detail) return children;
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
