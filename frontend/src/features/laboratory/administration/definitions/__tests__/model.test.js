import { webcrypto } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { code, correctionFields, definition, historyPage, normalizeCorrection, normalizeCreate, prepareCommand, receipt, revision, verifiedReceipt, version } from '../model';
import { actorId, at, later, createInput, correctionInput, current, independentDigest, original, requestId, subjectId } from './fixtures';
beforeEach(() => { vi.stubGlobal('crypto', webcrypto); });
const correction = before => prepareCommand({ action: 'correct', subjectId, before: before || current(), input: correctionInput({ expected_version: (before || current()).version }) }, actorId);

describe('review intent matches proposed Rust normalization', () => {
  it('requires explicit initial availability and keeps provenance out of create', () => {
    const { is_active: _unused, ...missing } = createInput();
    expect(() => normalizeCreate(missing)).toThrow();
    expect(() => normalizeCreate(createInput({ is_system_default: true }))).toThrow();
    expect(normalizeCreate(createInput({ code: '  u&e  ', category: '  ', result_unit: null }))).toMatchObject({ code: 'U&E', is_active: false, category: null, result_unit: null });
  });
  it.each(['\tCODE', 'CO DE', 'é', 'CODE\n', '\ufeffCODE'])('rejects unsupported permanent code %j', value => { expect(() => code(value)).toThrow(); });
  it('does not Unicode-fold or strip FEFF from scalar fields', () => {
    expect(normalizeCreate(createInput({ name: '\ufeffName\ufeff', category: '\u2003mixED\u2003' }))).toMatchObject({ name: '\ufeffName\ufeff', category: 'mixED' });
  });
  it.each(['\nName', 'Name\r', '\u0085Name', '\ud800'])('rejects raw controls and invalid scalars before trimming %j', name => { expect(() => normalizeCreate(createInput({ name }))).toThrow(); });
  it('counts Unicode scalars rather than UTF16 units and rejects overflow without truncation', () => {
    expect(normalizeCreate(createInput({ name: '🧪'.repeat(255) })).name).toHaveLength(510);
    expect(() => normalizeCreate(createInput({ name: '🧪'.repeat(256) }))).toThrow();
  });
  it('preserves omission independently from intentional null clears', () => {
    expect(normalizeCorrection(correctionInput({ changes: { category: null } })).changes).toEqual({ category: null });
    expect(normalizeCorrection(correctionInput({ changes: { name: ' New ' } })).changes).toEqual({ name: 'New' });
    expect(() => normalizeCorrection(correctionInput({ changes: {} }))).toThrow();
    expect(() => normalizeCorrection(correctionInput({ changes: { code: 'RENAME' } }))).toThrow();
    expect(() => normalizeCorrection(correctionInput({ changes: { name: null } }))).toThrow();
  });
  it('makes the UI choose Clear rather than interpreting an empty Set value as deletion', () => {
    const fields = Object.fromEntries(['name', 'category', 'specimen_type', 'result_unit'].map(key => [key, { mode: 'keep', value: '' }]));
    fields.category = { mode: 'set', value: ' ' }; expect(() => correctionFields(fields)).toThrow(/Clear/);
    fields.category = { mode: 'clear', value: '' }; expect(correctionFields(fields)).toEqual({ category: null });
    fields.name = { mode: 'clear' }; expect(() => correctionFields(fields)).toThrow();
  });
  it.each(['0', '01', '+1', '1.0', '1e3', '9223372036854775808', 7])('refuses noncanonical/out-of-range version %j', value => { expect(version(value)).toBe(false); });
  it('retains exact positive i64 extremes beyond JS safe integers', async () => {
    const before = current({ version: '9223372036854775806' }), command = await correction(before), result = original(command);
    expect(result.revision.after.version).toBe('9223372036854775807'); expect(receipt(result, { command, actorId })).toBe(result);
  });
});
describe('closed retained evidence and original-result invariants', () => {
  it('preserves raw untouched values outside new-entry bounds', async () => {
    const before = current({ code: ' raw identity ', category: 'x'.repeat(2000), result_unit: '\tlegacy unit', specimen_type: ' legacy specimen ' });
    expect(definition(before)).toBe(before);
    const command = await correction(before), result = original(command);
    expect(await verifiedReceipt(result, { command, requestId, actorId })).toBe(result);
    expect(result.revision.after.category).toBe(before.category); expect(result.revision.after.code).toBe(before.code);
    expect(result.revision.after.result_unit).toBe('\tlegacy unit');
  });
  it('creates a frozen normalized request UUID intent with an independently computed digest', async () => {
    const command = await prepareCommand({ action: 'create', input: createInput({ code: '  test  ' }) }, actorId);
    expect(command.digest).toBe(independentDigest(command.input)); expect(command.input.input.code).toBe('TEST');
    expect(Object.isFrozen(command.input.input)).toBe(true); expect(receipt(original(command), { command, requestId, actorId }).revision.before).toBeNull();
  });
  it('accepts an exact no-op at the maximum version without changing raw flags or time', async () => {
    const before = current({ version: '9223372036854775807', is_system_default: true });
    const command = await prepareCommand({ action: 'correct', subjectId, before, input: correctionInput({ expected_version: before.version, changes: { name: before.name } }) }, actorId);
    const result = original(command); expect(receipt(result, { command, actorId }).revision.changed).toBe(false); expect(result.revision.after).toEqual(before);
  });
  it.each(['created_at', 'updated_at', 'recorded_at'])('rejects a one-field creation publication corruption: %s', async field => {
    const command = await prepareCommand({ action: 'create', input: createInput() }, actorId), value = original(command);
    if (field === 'recorded_at') value.revision.recorded_at = '2026-11-05T12:00:00.000002Z';
    else value.revision.after[field] = '2026-11-05T12:00:00.000002Z';
    expect(() => receipt(value, { command, actorId })).toThrow();
    await expect(verifiedReceipt(value, { requestId, actorId })).rejects.toThrow();
  });
  it.each(['updated_at', 'catalog_changed_at', 'recorded_at'])('rejects one adverse nanosecond in a correction publication: %s', async field => {
    const command = await correction(), value = original(command), adverse = '2026-11-05T12:01:00.000002001Z';
    if (field === 'recorded_at') value.revision.recorded_at = adverse; else value.revision.after[field] = adverse;
    expect(() => receipt(value, { command, actorId })).toThrow();
    await expect(verifiedReceipt(value, { requestId, actorId })).rejects.toThrow();
  });
  it('compares equivalent offsets and trailing precision without requiring identical timestamp spelling', async () => {
    const command = await correction(), value = original(command);
    value.revision.after.updated_at = '2026-11-05T13:01:00.000002000+01:00';
    value.revision.after.catalog_changed_at = '2026-11-05T07:01:00.000002000-05:00';
    expect(receipt(value, { command, actorId })).toBe(value);
  });
  it('enforces Rust equality rather than a stronger publication ordering rule', async () => {
    const before = current({ created_at: later, updated_at: later });
    const command = await correction(before), value = original(command);
    value.revision.recorded_at = at; value.revision.after.updated_at = at; value.revision.after.catalog_changed_at = at;
    expect(receipt(value, { command, actorId })).toBe(value);
    const noOp = await prepareCommand({ action: 'correct', subjectId, before, input: correctionInput({ changes: { name: before.name } }) }, actorId);
    const retained = original(noOp); retained.revision.recorded_at = at;
    expect(receipt(retained, { command: noOp, actorId }).revision.after).toEqual(before);
  });
  it.each(['code', 'is_active', 'created_at'])('rejects an original that changes permanent/non-scalar %s', async field => {
    const command = await correction(), result = original(command); result.revision.after[field] = field === 'is_active' ? true : field === 'created_at' ? '2026-11-05T13:00:00Z' : 'DIFFERENT';
    expect(() => receipt(result, { command, actorId })).toThrow();
  });
  it('rejects another actor, request, command, subject or digest', async () => {
    const command = await correction(), good = original(command);
    for (const alter of [value => { value.revision.recorded_by_user_id = subjectId; }, value => { value.client_request_id = subjectId; }, value => { value.revision.command_id = subjectId; }, value => { value.revision.subject_id = actorId; }, value => { value.input_digest = '0'.repeat(64); }]) {
      const value = structuredClone(good); alter(value); expect(() => receipt(value, { command, requestId, actorId })).toThrow();
    }
  });
  it('independently rechecks generic reload receipt digest and exact revision target', async () => {
    const command = await correction(), value = original(command); value.input_digest = '0'.repeat(64);
    await expect(verifiedReceipt(value, { actorId, requestId })).rejects.toThrow();
    expect(() => revision(original(command).revision, { id: actorId })).toThrow();
  });
  it('rejects missing fields, extra fields and nullable-field omission in retained DTOs', () => {
    const value = current(); delete value.category; expect(() => definition(value)).toThrow();
    expect(() => definition(current({ reason: 'Do not expose this through current state' }))).toThrow();
    expect(() => definition(current({ version: 7 }))).toThrow();
  });
  it('accepts bounded metadata history and rejects embedded reason/bodies', () => {
    const row = { id: subjectId, command_id: requestId, action: 'correct', recorded_at: at, recorded_by_user_id: actorId, before_version: '7', after_version: '8', changed: true };
    const page = { data: [row], meta: {}, page: { limit: 25, has_next: false, next_cursor: null } };
    expect(historyPage(page)).toBe(page);
    expect(() => historyPage({ ...page, data: [{ ...row, reason: 'hidden' }] })).toThrow();
    expect(() => historyPage({ ...page, data: [row, row] })).toThrow();
  });
});
