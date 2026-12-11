export const ids = Array.from({ length: 8 }, (_, index) => `28282828-0000-4000-8000-${String(index + 1).padStart(12, '0')}`);
export const stamp = '2026-11-04T12:00:00.123456Z';
export const captured = overrides => ({ state: 'captured', catalog_version: '9007199254740993', captured_at: stamp,
  code: 'S28-RECORDED', name: 'Synthetic recorded definition', category: null, specimen_type: 'Synthetic recorded specimen', result_unit: 'recorded-unit', ...overrides });
export const unknown = () => ({ state: 'legacy_unknown', catalog_version: null, captured_at: null, code: null, name: null, category: null, specimen_type: null, result_unit: null });
export const result = definition => ({ id: ids[3], order_id: ids[0], specimen_id: ids[2], patient_id: ids[1], patient_code: 'SYNTHETIC-28', test_id: ids[4],
  test_name: 'Synthetic current label', value: '12', unit: null, status: 'entered', is_critical: false, entered_at: '2026-05-01T09:00:00Z', verified_at: null, ordered_definition: definition || captured() });
export const order = definition => ({ id: ids[0], patient_id: ids[1], patient_code: 'SYNTHETIC-28', priority: 'routine', status: 'specimen_collected', ordered_at: '2026-05-01T08:00:00Z', test_count: 1,
  order_tests: [{ id: ids[4], test_id: ids[4], test: { id: ids[4], code: 'S28-CURRENT', name: 'Synthetic current label', short_name: 'Synthetic current label', specimen_type: 'Synthetic current specimen', unit: 'current-unit', result_unit: 'current-unit', ordered_definition: definition || captured() }, result: null }],
  specimens: [{ id: ids[2], order_id: ids[0], patient_id: ids[1], patient_code: 'SYNTHETIC-28', specimen_type: 'Synthetic actual collected specimen', status: 'collected', collected_at: '2026-05-01T08:30:00Z' }] });
