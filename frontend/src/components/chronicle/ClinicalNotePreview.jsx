import { sectionKey } from '@/features/clinical-notes/model';

const labels = new Map([
  'Subjective', 'Objective', 'Assessment', 'Plan', 'Chief complaint', 'History',
  'History of present illness', 'Examination', 'Physical exam', 'Findings', 'Diagnosis',
  'Primary diagnosis', 'Investigations', 'Treatment', 'Recommendations', 'Follow up',
  'Summary', 'Notes', 'Review', 'Progress', 'Interventions', 'Evaluation',
].map(label => [sectionKey(label), label]));
const soap = new Map([['s', 'Subjective'], ['o', 'Objective'], ['a', 'Assessment'], ['p', 'Plan']]);

function sectionLabel(heading) {
  if (!/^[a-z _-]+$/i.test(heading)) return null;
  const key = sectionKey(heading);
  return labels.get(key) || soap.get(key);
}

function looksStructured(text) {
  return text.startsWith('{') || text.startsWith('[');
}

// The timeline may cut off mid-string. Read only top-level template text fields
// in source order. Never guess a partial escape, surface metadata or fetch a body.
function templateRows(text) {
  const rows = [];
  if (!text.startsWith('{')) return rows;
  const field = /\s*"([\w -]+)"\s*:\s*"((?:[^"\\]|\\.)*)("|$)\s*(,|}|…?$)/y;
  field.lastIndex = 1;
  while (rows.length < 2) {
    const match = field.exec(text);
    if (!match) break;
    const [, key, raw, closed, delimiter] = match;
    const label = sectionLabel(key);
    if (label && raw) {
      try {
        const value = JSON.parse(`"${raw}"`).trim();
        if (value && value !== '…' && !looksStructured(value)) {
          rows.push({ label, value: closed || value.endsWith('…') ? value : value + '…' });
        }
      } catch {
        break;
      }
    }
    if (delimiter !== ',') break;
  }
  return rows;
}

function narrativeRows(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    const label = colon > 0 && sectionLabel(line.slice(0, colon));
    if (label) {
      rows.push({ label, value: line.slice(colon + 1).trim() });
    } else if (rows.length) {
      rows.at(-1).value += ' ' + line;
    } else {
      return null;
    }
  }
  return rows.filter(row => row.value.trim()).slice(0, 2);
}

export default function ClinicalNotePreview({ preview }) {
  if (typeof preview !== 'string' || !preview.trim()) return null;
  const text = preview.trim();
  const rows = looksStructured(text) ? templateRows(text) : narrativeRows(text);
  if (!rows) return <p className="line-clamp-2 text-sm text-muted-foreground">{text}</p>;
  if (!rows.length) return null;
  return <dl className="space-y-0.5 text-sm">
    {rows.map(({ label, value }, index) => (
      <div className="flex min-w-0 items-baseline gap-2" key={`${label}-${index}`}>
        <dt className="max-w-[40%] shrink-0 text-xs font-medium text-foreground">{label}</dt>
        <dd className="truncate text-muted-foreground">{value}</dd>
      </div>
    ))}
  </dl>;
}
