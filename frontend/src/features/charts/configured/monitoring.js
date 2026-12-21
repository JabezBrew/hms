// Stable identity shared with hms-domain/src/charting/monitoring.rs.
// No facility configuration, patient information or policy lives in this catalogue.
const prefix = '7932be1a-7c8a-4c07-847a-7ed5a311';
const charts = [
  [1, 'Vital signs', ['blood_pressure', 'pulse', 'temperature', 'respiratory_rate', 'oxygen_saturation', 'news2']],
  [2, 'Pain assessment', ['pain_score']],
  [3, 'Blood glucose', ['blood_glucose']],
  [4, 'Oxygen therapy', ['oxygen_saturation', 'oxygen_support', 'oxygen_flow']],
  [5, 'Weight', ['weight']],
  [6, 'Fluid balance', []],
  [7, 'Wound care'], [8, 'Neurological observations'], [9, 'Drain review'],
  [10, 'Bowel chart'], [11, 'Feeding'], [12, 'Seizure record'],
  [13, 'Pressure area care'], [14, 'Postoperative checks'],
];
export const frequencies = [0, 15, 30, 60, 120, 240, 360, 480, 720, 1440];
export function frequency(n) {
  if (!n) return 'As needed';
  if (n < 60) return `Every ${n} minutes`;
  return n === 60 ? 'Hourly' : `Every ${n / 60} hours`;
}
export function monitoringChoices(audience, department = '') {
  const preferred = /surg|theatre|recovery/i.test(department) ? [7, 9, 14]
    : /paediatr|pediatr|neonat/i.test(department) ? [5, 11, 12]
    : /neuro/i.test(department) ? [8, 12] : [];
  return charts.filter(([code]) => code !== 6 || audience === 'admission')
    .map(([code, title, types]) => ({
      code, title, types, preferred: preferred.includes(code),
      id: prefix + (code + (audience === 'encounter' ? 256 : 0)).toString(16).padStart(4, '0'),
    })).sort((a,b) => Number(b.preferred) - Number(a.preferred));
}

export function readingsFor(pages, patientId, encounterId, allHistory) {
  const ids = new Set();
  return pages.flatMap(page => page.data).filter(row => {
    if (row.patient_id !== patientId || !row.id || ids.has(row.id) || !Number.isFinite(Date.parse(row.measured_at))) return false;
    if (!allHistory && (!encounterId || row.encounter_id !== encounterId)) return false;
    ids.add(row.id);
    return true;
  }).sort((a,b) => Date.parse(b.measured_at) - Date.parse(a.measured_at));
}

export function dueState(row, measured, now) {
  if (row.status !== 'active') return { label: row.status, due: false };
  if (row.interval_minutes == null) return { label: 'Active', due: false };
  if (!row.interval_minutes) return { label: 'As needed', due: false };
  if (!measured) return { label: 'First entry due', due: true };
  const target = Date.parse(measured) + row.interval_minutes * 60000;
  if (!Number.isFinite(target)) return { label: 'Check history', due: false };
  const due = target <= now;
  const sameDay = new Date(target).toDateString() === new Date(now).toDateString();
  const stamp = new Date(target).toLocaleString(undefined, {
    ...(!sameDay && { day: 'numeric', month: 'short' }), hour: '2-digit', minute: '2-digit',
  });
  return { label: (due ? 'Due ' : 'Next ') + stamp, due };
}
