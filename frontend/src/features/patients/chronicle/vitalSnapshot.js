import { scalarVital } from './scalarVitals';

const primary = ['pulse', 'oxygen_saturation', 'blood_pressure', 'temperature', 'respiratory_rate'];
const context = ['oxygen_support', 'news2', 'pain_score', 'blood_glucose', 'weight', 'height'];
const number = /^\d+(?:\.\d+)?$/;

function sameRound(a, b) {
  return Boolean(a?.observation_round_id && a.observation_round_id === b?.observation_round_id
    && a.patient_id === b.patient_id && a.encounter_id === b.encounter_id && a.visit_id === b.visit_id);
}

function numericValues(row) {
  const parts = String(row.value).split('/');
  if (parts.length !== (row.entry_type === 'blood_pressure' ? 2 : 1)
    || parts.some(part => !number.test(part) || !Number.isFinite(Number(part)))) return null;
  return parts.map(Number);
}

function comparableHistory(rows) {
  // Never bridge a unit change, a gap in numeric data or ambiguous time order.
  const latest = rows[0];
  if (!latest.unit || (!latest.encounter_id && !latest.visit_id)) return [];
  const points = [];
  for (const row of rows) {
    const time = Date.parse(row.measured_at);
    const values = numericValues(row);
    if (!values || !Number.isFinite(time) || row.unit !== latest.unit || row.patient_id !== latest.patient_id
      || row.encounter_id !== latest.encounter_id || row.visit_id !== latest.visit_id) break;
    if (points.length && time >= points.at(-1).time) {
      points.pop();
      break;
    }
    points.push({ time, values, value: row.value });
    if (points.length === 5) break;
  }
  return points.reverse();
}

function bodyMassIndex(weight, height) {
  if (!sameRound(weight, height) || weight.unit !== 'kg' || height.unit !== 'cm'
    || !number.test(weight.value) || !number.test(height.value)
    || !(Number(weight.value) > 0 && Number(height.value) > 0)) return null;
  const bmi = Number(weight.value) / (Number(height.value) / 100) ** 2;
  if (!Number.isFinite(bmi)) return null;
  return { id: 'bmi', name: 'BMI', value: bmi.toFixed(1), unit: 'kg/m²', timestamp: weight.measured_at };
}

export function vitalSnapshot(entries, encounterId) {
  const byType = new Map();
  for (const entry of entries) {
    if (!byType.has(entry.entry_type)) byType.set(entry.entry_type, []);
    byType.get(entry.entry_type).push(entry);
  }
  const latest = kind => byType.get(kind)?.[0];
  const recent = [];
  for (const kind of primary) {
    const row = latest(kind);
    const vital = scalarVital(row);
    if (vital) recent.push({ ...vital, history: comparableHistory(byType.get(kind)) });
  }
  const anchor = entries.find(row => primary.includes(row.entry_type)) ?? entries[0];
  for (const kind of context) {
    const row = latest(kind);
    const vital = scalarVital(row);
    if (!vital || row.patient_id !== anchor.patient_id) continue;
    const sameContext = encounterId ? row.encounter_id === encounterId
      : row.encounter_id === anchor.encounter_id && row.visit_id === anchor.visit_id;
    if (!sameContext) continue;
    if (kind === 'oxygen_support') {
      if (!sameRound(row, latest('oxygen_saturation') ?? anchor)) continue;
      vital.wide = true;
      const flow = latest('oxygen_flow');
      if (sameRound(row, flow) && row.value !== 'Room air') {
        vital.value = `${row.value} · ${flow.value}\u00a0${flow.unit}`;
      }
    }
    if (kind === 'news2' && !sameRound(row, anchor)) continue;
    recent.push(vital);
    if (kind === 'height') {
      const bmi = bodyMassIndex(latest('weight'), row);
      if (bmi) recent.push(bmi);
    }
  }
  return recent;
}
