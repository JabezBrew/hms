export const SCALAR_VITAL_LABELS = new Map([
  ['blood_pressure', 'BP'],
  ['pulse', 'HR'],
  ['temperature', 'Temp'],
  ['oxygen_saturation', 'SpO2'],
  ['respiratory_rate', 'RR'],
  ['weight', 'Weight'],
  ['height', 'Height'],
  ['oxygen_support', 'O₂ support'],
  ['oxygen_flow', 'O₂ flow'],
  ['blood_glucose', 'Glucose'],
  ['pain_score', 'Pain'],
  ['news2', 'NEWS2 (recorded)'],
]);

export function formatVitalUnit(unit) {
  if (unit === 'C') return '°C';
  if (unit === 'F') return '°F';
  return unit ?? null;
}

export function scalarVital(entry) {
  const name = SCALAR_VITAL_LABELS.get(entry?.entry_type);
  if (!name || !String(entry.value ?? '').trim()) return null;
  return {
    id: entry.id,
    name,
    value: entry.value,
    unit: entry.unit ?? null,
    timestamp: entry.measured_at,
  };
}

export function normalizeScalarVitals(entries) {
  const latestByType = new Map();
  // Chronicle startup orders observations by measured time, newest first.
  for (const entry of entries) {
    if (latestByType.has(entry?.entry_type)) continue;
    const vital = scalarVital(entry);
    if (vital) latestByType.set(entry.entry_type, vital);
  }

  return Array.from(latestByType.values());
}

const roundOrder = [...SCALAR_VITAL_LABELS.keys()];

// Historical rows have no trustworthy round identity. Never infer membership
// from time, adjacency, or the order in which the pages arrived.
function roundKey(row) {
  const id = row.data.observation_round_id;
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  return JSON.stringify([
    row.patient_id ?? row.data.patient_id, row.encounter_id, row.visit_id, row.admission_id,
    row.author_id, row.author, row.data.recorded_by_user_id, id,
  ]);
}

export function groupVitalRounds(rows) {
  const rounds = new Map();
  for (const row of rows) {
    if (row.type !== 'vitals' || !SCALAR_VITAL_LABELS.has(row.data?.entry_type)
      || !String(row.data.value ?? '').trim()) continue;
    const key = roundKey(row);
    if (!key) continue;
    if (!rounds.has(key)) rounds.set(key, []);
    rounds.get(key).push(row);
  }

  // Group only unambiguous sets, after cursor overlaps have been removed.
  // Leave the card at the first reading's position, including timestamp ties.
  const grouped = new Map();
  for (const readings of rounds.values()) {
    if (readings.length < 2 || new Set(readings.map(row => row.data.entry_type)).size !== readings.length) continue;
    const [first, ...rest] = readings;
    readings.sort((a, b) => roundOrder.indexOf(a.data.entry_type) - roundOrder.indexOf(b.data.entry_type));
    const data = Object.fromEntries(readings.map(({ data: { entry_type, value, unit } }) =>
      [entry_type, unit ? `${value} ${unit}` : String(value)]));
    grouped.set(first, { ...first, title: 'Vitals', content: '', summary: '', data, observation_round_id: first.data.observation_round_id, vitalRound: readings });
    for (const row of rest) grouped.set(row, null);
  }
  return grouped.size ? rows.map(row => grouped.has(row) ? grouped.get(row) : row).filter(Boolean) : rows;
}
