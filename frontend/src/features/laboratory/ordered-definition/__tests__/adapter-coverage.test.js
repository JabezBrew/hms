// Planned adapter/HTTP-boundary controls. No native producer or database proof.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { laboratoryApi } from '@/lib/api/laboratory';
import { patientsApi } from '@/features/patients/api';
import { configureV2ApiClient, __resetV2ApiClientForTests } from '@/lib/api/v2/client';
import { captured, unknown, ids, order, result } from './fixtures';
const runtime = window.__HMS_RUNTIME_CONFIG__;
const json = data => new Response(JSON.stringify({ data, page: { limit: 25, has_next: false, next_cursor: null }, meta: {} }), { headers: { 'content-type': 'application/json' } });
beforeEach(() => { __resetV2ApiClientForTests(); window.__HMS_RUNTIME_CONFIG__ = { apiMode: 'rust-v2', v2ApiBaseUrl: 'http://localhost/api/v2' }; configureV2ApiClient({ getAccessToken: () => null, getFacilityCode: () => 'QA28', canRefreshSession: () => false }); vi.stubGlobal('fetch', vi.fn()); });
afterEach(() => { __resetV2ApiClientForTests(); vi.unstubAllGlobals(); window.__HMS_RUNTIME_CONFIG__ = runtime; });

const calls = [
  ['order list', () => laboratoryApi.getLabOrders(), () => [order()], value => value.results[0].order_tests[0].test.ordered_definition],
  ['paged order list', () => laboratoryApi.getLabOrdersPaginated(), () => [order()], value => value.results[0].order_tests[0].test.ordered_definition],
  ['order detail', () => laboratoryApi.getLabOrder(ids[0]), () => order(), value => value.order_tests[0].test.ordered_definition],
  ['order create', () => laboratoryApi.createLabOrder({ patient_id: ids[1], test_ids: [ids[4]], priority: 'routine' }), () => order(), value => value.order_tests[0].test.ordered_definition],
  ['result list', () => laboratoryApi.getLabResults(), () => [result()], value => value.results[0].ordered_definition],
  ['paged result list', () => laboratoryApi.getLabResultsPaginated(), () => [result()], value => value.results[0].ordered_definition],
  ['result detail', () => laboratoryApi.getLabResult(ids[3]), () => result(), value => value.ordered_definition],
  ['result create', () => laboratoryApi.createLabResult({ specimen_id: ids[2], test_id: ids[4], value: '12', unit: 'entered' }), () => result(), value => value.ordered_definition],
  ['single verify', () => laboratoryApi.verifyLabResult(ids[3]), () => result(), value => value.ordered_definition],
  ['bulk result create', () => laboratoryApi.bulkCreateResults({ order_id: ids[0], specimen_id: ids[2], results: [{ test_id: ids[4], value: '12', unit: 'entered' }] }), () => ({ created_count: 1, message: 'Synthetic result', results: [result()] }), value => value.results[0].ordered_definition],
];
it.each(calls)('preserves the recorded observation through actual %s adapter', async (_name, invoke, wire, observation) => {
  fetch.mockResolvedValueOnce(json(wire())); const value = await invoke();
  expect(observation(value)).toEqual(captured());
  const options = fetch.mock.calls[0][1];
  if (options.body) expect(options.body).not.toContain('ordered_definition');
});
it('validates bulk-created result items rather than accepting a valid count with a malformed item', async () => {
  const bad = result(); delete bad.ordered_definition;
  fetch.mockResolvedValueOnce(json({ created_count: 1, message: 'Synthetic result', results: [bad] }));
  await expect(laboratoryApi.bulkCreateResults({ order_id: ids[0], specimen_id: ids[2], results: [{ test_id: ids[4], value: '12', unit: null }] })).rejects.toBeDefined();
});
const timeline = definition => ({ data: [{ id: ids[3], entry_id: ids[3], type: 'lab_result', entry_type: 'lab_result', timestamp: '2026-05-01T09:00:00Z', occurred_at: '2026-05-01T09:00:00Z', title: 'Synthetic current label', data: result(definition) }], page: { limit: 20, has_next: true, next_cursor: 'synthetic-page-2' } });
const startup = definition => ({ patient: { id: ids[1], patient_code: 'SYNTHETIC-28', display_name: 'Synthetic patient' }, active_context: {}, lab_results: [result(definition)], summaries: { labs: [result(definition)] }, timeline: timeline(definition) });
it('adapts compact startup and cursor pages without changing the nested clinical data', async () => {
  const row = { id: ids[3], type: 'lab_result', occurred_at: '2026-05-01T09:00:00Z', data: result(captured()) };
  const vital = { id: ids[6], entry_type: 'pulse', measured_at: row.occurred_at, value: '70' };
  const data = {
    patient: { id: ids[1] },
    active_context: { encounter: { id: ids[2], patient_id: ids[1] }, admission: null },
    summaries: { medications: [], labs: [row.data], problems: [], allergies: [], vitals: [vital] },
    prescriptions: [{ id: ids[5], status: 'active' }],
    timeline: { data: [row], page: { has_next: true, next_cursor: 'next' } },
  };
  fetch.mockResolvedValueOnce(json(data));
  const first = await patientsApi.getPatientChronicleStartup(ids[1]);
  expect(first.lab_results).toBe(first.summaries.labs);
  expect(first.lab_results[0].ordered_definition).toEqual(captured());
  expect(first.active_encounter).toBe(first.active_context.encounter);
  expect(first.active_medications).toEqual([]);
  expect(first.chart_entries).toBe(first.summaries.vitals);
  expect(first.latest_vitals).toBe(first.chart_entries[0]);
  expect(first.timeline.results[0]).toMatchObject({
    id: row.id, entry_type: row.type, timestamp: row.occurred_at, data: { ordered_definition: captured() },
  });
  fetch.mockResolvedValueOnce(json([{ id: ids[6], type: 'vitals', occurred_at: row.occurred_at, data: vital }]));
  const next = await patientsApi.getPatientChronicleTimeline(ids[1], { cursor: first.timeline.next_cursor });
  expect(next.results[0]).toMatchObject({ entry_type: 'vitals', timestamp: row.occurred_at, data: vital });
  expect(new URL(fetch.mock.calls[1][0]).searchParams.get('cursor')).toBe('next');
});
it('carries the same validated facts through startup lab slices, startup timeline and independent cursor pages', async () => {
  fetch.mockResolvedValueOnce(json(startup(captured())));
  const first = await patientsApi.getPatientChronicleStartup(ids[1], { type: 'labs' });
  expect(first.lab_results[0].ordered_definition).toEqual(captured());
  expect(first.summaries.labs[0].ordered_definition).toEqual(captured());
  expect(first.timeline.results[0].data.ordered_definition).toEqual(captured());
  expect(first.timeline.results[0].data.unit).toBeNull();
  fetch.mockResolvedValueOnce(json(timeline(unknown()).data));
  const next = await patientsApi.getPatientChronicleTimeline(ids[1], { cursor: first.timeline.next_cursor });
  expect(next.results[0].data.ordered_definition).toEqual(unknown());
  expect(next.results[0].data.test_name).toBe('Synthetic current label');
});
it.each(['summary', 'legacy copy', 'seeded timeline', 'independent timeline'])('refuses a malformed current %s instead of dropping its lab or presenting old cached history', async seam => {
  const value = seam === 'independent timeline' ? timeline(captured()) : startup(captured());
  if (seam === 'summary') delete value.summaries.labs[0].ordered_definition;
  else if (seam === 'legacy copy') delete value.lab_results[0].ordered_definition;
  else if (seam === 'seeded timeline') delete value.timeline.data[0].data.ordered_definition;
  else delete value.data[0].data.ordered_definition;
  fetch.mockResolvedValueOnce(json(seam === 'independent timeline' ? value.data : value));
  const invoke = seam === 'independent timeline' ? () => patientsApi.getPatientChronicleTimeline(ids[1]) : () => patientsApi.getPatientChronicleStartup(ids[1]);
  await expect(invoke()).rejects.toBeDefined();
});

it('distinguishes orders sharing a UUID prefix and uses the same searchable ID on their results', async () => {
  const secondId = ids[6];
  const page = [order(), { ...order(), id: secondId, specimens: [] }];
  fetch.mockResolvedValueOnce(json(page));
  const orders = await laboratoryApi.getLabOrdersPaginated();
  expect(orders.results.map(row => row.order_number)).toEqual([ids[0], secondId]);
  fetch.mockResolvedValueOnce(json([result(), { ...result(), id: ids[7], order_id: secondId }]));
  const results = await laboratoryApi.getLabResultsPaginated();
  expect(results.results.map(row => row.order_number)).toEqual([ids[0], secondId]);
});
