import { useMemo } from 'react';
import Plus from 'lucide-react/dist/esm/icons/plus.js';
import { Button } from '@/components/ui/button';
import { NoteSections } from './NoteSections';

function utcStamp(at) {
  return at.toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
}

function observationText(row, isLab, commonTime) {
  // Preserve each observation's own time and unit. A historical lab without
  // its ordered definition must not be re-labelled using today's catalogue.
  if (!row.timestamp || !row.name || row.value == null || String(row.value).trim() === '') return [];
  if (isLab && (row.ordered_definition?.state !== 'captured' || row.status !== 'verified'
    || !row.verified_at || !Number.isFinite(Date.parse(row.verified_at)) || row.observed_value == null)) return [];
  const at = new Date(row.timestamp);
  if (!Number.isFinite(at.getTime())) return [];
  const flag = row.abnormal_direction || (row.is_abnormal ? 'abnormal' : '');
  return [`${row.name} ${row.value}${row.unit ? ' ' + row.unit : ''}${flag ? ' (' + flag + ')' : ''}${commonTime ? '' : ' · ' + utcStamp(at)}`];
}

function prescriptionText(row) {
  const { medication_name, dose, route, frequency, prn_policy: policy } = row;
  if (row.status !== 'active' || !medication_name || !dose || !route || !frequency) return null;
  const prescription = [medication_name, dose, route, frequency].join(' ');
  if (!policy) return /prn|as.needed/i.test(frequency) ? null : prescription;
  if (!policy.indication || !policy.minimum_interval_hours || !policy.maximum_doses_per_24_hours) return null;
  return `${prescription} · PRN for ${policy.indication}, minimum interval ${policy.minimum_interval_hours} h, maximum ${policy.maximum_doses_per_24_hours} doses per 24 h`;
}

function narrative(body) {
  const first = body.trimStart()[0];
  if (first !== '[' && first !== '{') return true;
  try {
    const value = JSON.parse(body);
    return !value || typeof value !== 'object';
  } catch {
    return true;
  }
}

function chartSummaries(chart) {
  const firstTime = chart.recentVitals[0]?.timestamp;
  const commonTime = firstTime && Number.isFinite(Date.parse(firstTime))
    && chart.recentVitals.every(row => row.timestamp === firstTime) ? utcStamp(new Date(firstTime)) : '';
  const groups = [
    ['Vitals', chart.recentVitals.flatMap(row => observationText(row, false, commonTime))],
    ['Labs', chart.labResults.flatMap(row => observationText(row, true))],
    ['Medications', chart.medications.map(prescriptionText)],
    ['Problems', chart.problemSummaries.map(row =>
      row.label && row.status ? `${row.label} (${row.status})` : null)],
  ].filter(([, rows]) => rows.length && rows.every(Boolean));
  return groups.map(([label, rows]) => {
    const heading = label === 'Labs' ? 'Verified labs' : label === 'Medications' ? 'Active prescriptions' : label;
    const stamp = label === 'Vitals' && commonTime ? ' · ' + commonTime : '';
    const text = [`${heading} · patient chart summary across visits${stamp}`, ...rows].join('\n');
    return { label, text };
  });
}

export function NoteChartInserts({ chart, body, onChange }) {
  const groups = useMemo(() => chartSummaries(chart), [chart]);
  if (!narrative(body)) return null;
  return (
    <>
      {groups.length > 0 && (
        <div role="group" aria-label="Insert from this chart" className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
          <span className="w-full text-xs font-medium text-muted-foreground">Insert chart summary across visits</span>
          {groups.map(({ label, text }) => (
            <Button key={label} type="button" size="sm" variant="outline" className="h-7 shrink-0 px-2.5 text-xs text-primary"
              aria-label={`Insert ${label.toLowerCase()}`}
              disabled={body.includes(text)}
              onClick={() => onChange([body, text].filter(Boolean).join('\n\n'))}>
              <Plus className="size-3.5" aria-hidden="true" />{label}
            </Button>
          ))}
        </div>
      )}
      <NoteSections body={body} onChange={onChange} />
    </>
  );
}
