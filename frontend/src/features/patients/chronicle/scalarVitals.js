export const SCALAR_VITAL_LABELS = new Map([
  ['temperature', 'Temp'],
  ['pulse', 'HR'],
  ['blood_pressure', 'BP'],
  ['oxygen_saturation', 'SpO2'],
  ['respiratory_rate', 'RR'],
  ['weight', 'Weight'],
]);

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
