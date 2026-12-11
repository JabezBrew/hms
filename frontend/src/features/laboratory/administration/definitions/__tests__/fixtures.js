// Synthetic DTO fixtures only. These do not establish live authority or wire acceptance.
import { createHash } from 'node:crypto';
export const actorId = '11000000-0000-4000-8000-000000000001';
export const subjectId = '22000000-0000-4000-8000-000000000002';
export const requestId = '33000000-0000-4000-8000-000000000003';
export const revisionId = '44000000-0000-4000-8000-000000000004';
export const commandId = '55000000-0000-4000-8000-000000000005';
export const at = '2026-11-05T12:00:00.000001Z';
export const later = '2026-11-05T12:01:00.000002Z';
export const current = overrides => ({ id: subjectId, code: 'RAW_TEST', name: 'Synthetic retained test', category: 'raw category', specimen_type: 'serum', result_unit: 'raw unit',
  is_active: false, is_system_default: false, is_facility_modified: false, created_at: at, updated_at: at, version: '7', catalog_changed_at: null, ...overrides });
export const createInput = overrides => ({ client_request_id: requestId, code: 'CUSTOM_TEST', name: 'Synthetic custom test', category: null, specimen_type: 'serum', result_unit: null, is_active: false, reason: 'Synthetic reviewed creation', ...overrides });
export const correctionInput = overrides => ({ client_request_id: requestId, expected_version: '7', changes: { name: 'Synthetic corrected test' }, reason: 'Synthetic reviewed correction', ...overrides });
const sorted = value => Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
export const independentDigest = value => createHash('sha256').update(JSON.stringify(sorted(value))).digest('hex');
export function original(command) {
  const input = command.input, before = input.action === 'create' ? null : structuredClone(command.before);
  const changed = !before || Object.entries(input.input.changes).some(([key, value]) => before[key] !== value);
  const after = before ? { ...before, ...input.input.changes, ...(changed ? { version: String(BigInt(before.version) + 1n), updated_at: later, catalog_changed_at: later, is_facility_modified: before.is_facility_modified || before.is_system_default } : {}) }
    : current({ ...Object.fromEntries(['code', 'name', 'category', 'specimen_type', 'result_unit', 'is_active'].map(key => [key, input.input[key]])), version: '1' });
  return { command_id: commandId, client_request_id: input.input.client_request_id, input_digest: independentDigest(input), reviewed_input: structuredClone(input),
    revision: { id: revisionId, command_id: commandId, subject_id: after.id, action: input.action, before, after, recorded_at: before ? later : at, recorded_by_user_id: actorId, changed } };
}
