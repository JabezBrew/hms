// Some laboratories send one report as a single text value. Format only
// complete, labelled readings. Never create observations, thresholds or units.
const labelled = /^([\p{L}][\p{L}\d /()+.%-]{0,55}?)\s*[:=]\s*(.+)$/u;
const reading = /^([\p{L}][\p{L}\d /()+.%-]{0,55}?)\s+(.+)$/u;
const numeric = /^(?:[<>≤≥]=?\s*)?[+-]?(?:\d+(?:\.\d+)?|\.\d+)\s*(?:%|fL|pg|(?:[mkµμnu]?mol|[mkµμn]?g|[mi]?u|IU|mEq)\/(?:dL|mL|L)|[×x]?10(?:\^\d{1,2}|[⁰¹²³⁴⁵⁶⁷⁸⁹]{1,2})\/L)$/iu;
const qualitative = /^(?:negative|positive|trace|\d\+)$/i;

export function reportRows(value) {
  if (typeof value !== 'string') return null;
  const parts = value.trim().split(/[,;]|\r?\n/);
  if (parts.length < 2) return null;
  const rows = [];
  const seen = new Set();
  for (const part of parts) {
    if (part.length > 128) return null;
    const match = labelled.exec(part.trim()) || reading.exec(part.trim());
    if (!match || (!numeric.test(match[2]) && !qualitative.test(match[2])) || seen.has(match[1].toLowerCase())) return null;
    seen.add(match[1].toLowerCase());
    rows.push({ name: match[1], value: match[2] });
  }
  return rows;
}

// “summary” is a report format in the demo catalogue, never a measurement.
export function readingUnit(unit) {
  return typeof unit === 'string' && unit.trim().toLowerCase() === 'summary' ? null : unit;
}
