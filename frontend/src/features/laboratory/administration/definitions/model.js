import { canonical, exact, inputDigest, same, validId } from '../model';

export const MAX_VERSION = 9223372036854775807n;
export const SCALARS = Object.freeze(['name', 'category', 'specimen_type', 'result_unit']);
const CREATE = ['client_request_id', 'code', ...SCALARS, 'is_active', 'reason'];
const DEFINITION = ['id', 'code', ...SCALARS, 'is_active', 'is_system_default', 'is_facility_modified', 'created_at', 'updated_at', 'version', 'catalog_changed_at'];
const REVISION = ['id', 'command_id', 'subject_id', 'action', 'before', 'after', 'recorded_at', 'recorded_by_user_id', 'changed'];
const HISTORY = ['id', 'command_id', 'action', 'recorded_at', 'recorded_by_user_id', 'before_version', 'after_version', 'changed'];
const isText = value => typeof value === 'string';
const nullableText = value => value === null || isText(value);
const trim = value => value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
export const definitionUnavailable = () => new Error('Current test definition evidence could not be confirmed. Refresh and review again.');
const requireEvidence = value => { if (!value) throw definitionUnavailable(); };
export function version(value) {
  return isText(value) && /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= MAX_VERSION;
}
function wellFormed(value, { rejectControls = false } = {}) {
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index);
    if (rejectControls && (unit <= 0x1f || (unit >= 0x7f && unit <= 0x9f))) return false;
    if (unit >= 0xd800 && unit <= 0xdbff) { const low = value.charCodeAt(++index); if (!(low >= 0xdc00 && low <= 0xdfff)) return false; }
    else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
  }
  return true;
}
function text(value, characters, bytes, label, nullable = false) {
  if (value === null && nullable) return null;
  if (!isText(value) || !wellFormed(value, { rejectControls: true })) throw new Error(`Enter ${label} without control characters.`);
  const normalized = trim(value);
  if (!normalized && nullable) return null;
  if (!normalized || [...normalized].length > characters || new TextEncoder().encode(normalized).length > bytes) throw new Error(`Enter ${label} using up to ${characters} characters.`);
  return normalized;
}
export { text as normalizeCatalogText };
export function code(value) {
  if (!isText(value)) throw new Error('Enter a permanent test code.');
  // Rust trims ASCII spaces only, then uppercases ASCII bytes only.
  const normalized = value.replace(/^ +| +$/g, '').replace(/[a-z]/g, letter => letter.toUpperCase());
  if (!/^[\x21-\x7e]{1,20}$/.test(normalized)) throw new Error('Use a code of 1–20 printable ASCII characters without whitespace.');
  return normalized;
}
const scalar = (key, value) => key === 'name' ? text(value, 255, 1020, 'a name')
  : key === 'specimen_type' ? text(value, 50, 200, 'a specimen type') : text(value, 30, 120, key === 'category' ? 'a category' : 'a result unit', true);
export function normalizeCreate(value) {
  requireEvidence(exact(value, CREATE) && validId(value.client_request_id) && typeof value.is_active === 'boolean');
  return { client_request_id: value.client_request_id.toLowerCase(), code: code(value.code),
    ...Object.fromEntries(SCALARS.map(key => [key, scalar(key, value[key])])), is_active: value.is_active,
    reason: text(value.reason, 1000, 4000, 'a reason') };
}
export function normalizeCorrection(value) {
  requireEvidence(exact(value, ['client_request_id', 'expected_version', 'changes', 'reason']) && validId(value.client_request_id) && version(value.expected_version));
  const changes = value.changes;
  requireEvidence(changes && typeof changes === 'object' && !Array.isArray(changes) && Object.keys(changes).length > 0
    && Object.keys(changes).every(key => SCALARS.includes(key)));
  return { client_request_id: value.client_request_id.toLowerCase(), expected_version: value.expected_version,
    changes: Object.fromEntries(Object.keys(changes).map(key => [key, scalar(key, changes[key])])),
    reason: text(value.reason, 1000, 4000, 'a reason') };
}
export function reviewedInput(value) {
  if (value?.action === 'create' && exact(value, ['action', 'input'])) {
    const normalized = { action: 'create', input: normalizeCreate(value.input) }; requireEvidence(same(value, normalized)); return value;
  }
  requireEvidence(value?.action === 'correct' && exact(value, ['action', 'subject_id', 'input']) && validId(value.subject_id));
  const normalized = { action: 'correct', subject_id: value.subject_id.toLowerCase(), input: normalizeCorrection(value.input) };
  requireEvidence(same(value, normalized)); return value;
}
const instant = value => {
  if (!isText(value)) return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]), leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return month > 0 && month <= 12 && day > 0 && day <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]
    && Number(match[4]) < 24 && Number(match[5]) < 60 && Number(match[6]) <= 60
    && (match[7] === 'Z' || (Number(match[7].slice(1, 3)) < 24 && Number(match[7].slice(4)) < 60));
};
// Compare RFC3339 instants at nanosecond precision, without Date.parse's
// fractional truncation. Offset spelling and trailing zeros do not change time.
// Do not impose ordering against earlier timestamps: the database clock may
// move. Only the publication equalities actually assigned by Rust are checked.
function publicationInstant(value) {
  requireEvidence(instant(value));
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:)(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  const seconds = Number(match[2]);
  const whole = Date.parse(`${match[1]}${seconds === 60 ? '59' : match[2]}Z`);
  requireEvidence(Number.isSafeInteger(whole));
  const zone = match[4], offset = zone === 'Z' ? 0 : (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(4)));
  return BigInt(whole) * 1000000n + BigInt((match[3] || '').padEnd(9, '0'))
    + (seconds === 60 ? 1000000000n : 0n) - BigInt(offset) * 60000000000n;
}
export function definition(value, id = null) {
  requireEvidence(exact(value, DEFINITION) && validId(value.id) && (!id || value.id === id.toLowerCase())
    && isText(value.code) && isText(value.name) && nullableText(value.category) && isText(value.specimen_type) && nullableText(value.result_unit)
    && ['code', ...SCALARS].every(key => value[key] === null || wellFormed(value[key]))
    && ['is_active', 'is_system_default', 'is_facility_modified'].every(key => typeof value[key] === 'boolean')
    && instant(value.created_at) && instant(value.updated_at) && version(value.version)
    && (value.catalog_changed_at === null || instant(value.catalog_changed_at)));
  // Do not normalize, bound or truncate retained raw observations.
  return value;
}
export function revision(value, { id = null, revisionId = null, actorId = null } = {}) {
  requireEvidence(exact(value, REVISION) && validId(value.id) && validId(value.command_id) && validId(value.subject_id)
    && (!revisionId || value.id === revisionId.toLowerCase()) && (!id || value.subject_id === id.toLowerCase())
    && ['create', 'correct'].includes(value.action) && typeof value.changed === 'boolean' && instant(value.recorded_at)
    && validId(value.recorded_by_user_id) && (!actorId || value.recorded_by_user_id === actorId.toLowerCase()));
  const after = definition(value.after, value.subject_id);
  const recorded = publicationInstant(value.recorded_at);
  if (value.action === 'create') requireEvidence(value.before === null && value.changed && after.version === '1' && !after.is_system_default && !after.is_facility_modified && after.catalog_changed_at === null
    && publicationInstant(after.created_at) === recorded && publicationInstant(after.updated_at) === recorded);
  else {
    const before = definition(value.before, value.subject_id);
    requireEvidence(['id', 'code', 'created_at', 'is_active', 'is_system_default'].every(key => same(before[key], after[key])));
    const changed = SCALARS.some(key => !same(before[key], after[key]));
    requireEvidence(value.changed === changed && BigInt(after.version) === BigInt(before.version) + (changed ? 1n : 0n));
    if (!changed) requireEvidence(same(before, after));
    else requireEvidence(after.is_facility_modified === (before.is_facility_modified || before.is_system_default) && after.catalog_changed_at !== null
      && publicationInstant(after.updated_at) === recorded && publicationInstant(after.catalog_changed_at) === recorded);
  }
  return value;
}
export function receipt(value, { requestId, actorId, command = null } = {}) {
  requireEvidence(exact(value, ['command_id', 'client_request_id', 'input_digest', 'reviewed_input', 'revision']) && validId(value.command_id)
    && validId(value.client_request_id) && (!requestId || value.client_request_id === requestId.toLowerCase())
    && /^[0-9a-f]{64}$/.test(value.input_digest));
  const input = reviewedInput(value.reviewed_input), result = revision(value.revision, { actorId });
  requireEvidence(result.command_id === value.command_id && input.input.client_request_id === value.client_request_id && input.action === result.action);
  if (input.action === 'create') {
    requireEvidence(['code', ...SCALARS, 'is_active'].every(key => same(input.input[key], result.after[key])));
  } else {
    requireEvidence(result.subject_id === input.subject_id && result.before.version === input.input.expected_version);
    for (const key of SCALARS) requireEvidence(same(result.after[key], Object.hasOwn(input.input.changes, key) ? input.input.changes[key] : result.before[key]));
  }
  if (command) requireEvidence(value.input_digest === command.digest && same(input, command.input) && same(result.before, command.before));
  return value;
}
export async function verifiedReceipt(value, expected) {
  receipt(value, expected); requireEvidence(value.input_digest === await inputDigest(value.reviewed_input)); return value;
}
function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
export async function prepareCommand({ action, input, subjectId, before = null }, actorId) {
  requireEvidence(validId(actorId));
  const fixed = action === 'create' ? { action, input: normalizeCreate(input) }
    : { action, subject_id: String(subjectId).toLowerCase(), input: normalizeCorrection(input) };
  reviewedInput(fixed);
  if (action === 'create') requireEvidence(before === null);
  else { definition(before, fixed.subject_id); requireEvidence(before.version === fixed.input.expected_version); }
  return freeze({ actorId: actorId.toLowerCase(), input: structuredClone(fixed), before: structuredClone(before), digest: await inputDigest(fixed) });
}
export async function validateCommand(value) {
  requireEvidence(exact(value, ['actorId', 'input', 'before', 'digest']) && validId(value.actorId)); reviewedInput(value.input);
  requireEvidence(value.digest === await inputDigest(value.input));
  if (value.input.action === 'create') requireEvidence(value.before === null);
  else { definition(value.before, value.input.subject_id); requireEvidence(value.before.version === value.input.input.expected_version); }
  return value;
}
export function historyItem(value) {
  requireEvidence(exact(value, HISTORY) && validId(value.id) && validId(value.command_id) && validId(value.recorded_by_user_id)
    && ['create', 'correct'].includes(value.action) && typeof value.changed === 'boolean' && instant(value.recorded_at) && version(value.after_version));
  if (value.action === 'create') requireEvidence(value.before_version === null && value.after_version === '1' && value.changed);
  else requireEvidence(version(value.before_version) && BigInt(value.after_version) === BigInt(value.before_version) + (value.changed ? 1n : 0n));
  return value;
}
export function historyPage(value) {
  requireEvidence(exact(value, ['data', 'meta', 'page']) && value.meta && typeof value.meta === 'object' && !Array.isArray(value.meta)
    && exact(value.page, ['limit', 'has_next', 'next_cursor']) && Number.isSafeInteger(value.page.limit) && value.page.limit > 0 && value.page.limit <= 100
    && typeof value.page.has_next === 'boolean' && (value.page.has_next ? isText(value.page.next_cursor) && value.page.next_cursor.length > 0 : value.page.next_cursor === null)
    && Array.isArray(value.data) && value.data.length <= value.page.limit);
  value.data.forEach(historyItem); requireEvidence(new Set(value.data.map(row => row.id)).size === value.data.length); return value;
}
export const exactJson = value => JSON.stringify(canonical(value));
export function correctionFields(fields) {
  const result = {};
  for (const key of SCALARS) {
    const field = fields[key]; requireEvidence(field && ['keep', 'set', 'clear'].includes(field.mode));
    if (field.mode === 'clear') { requireEvidence(['category', 'result_unit'].includes(key)); result[key] = null; }
    if (field.mode === 'set') {
      const value = scalar(key, field.value);
      if (value === null) throw new Error('Choose Clear recorded value explicitly to remove a nullable field.');
      result[key] = value;
    }
  }
  requireEvidence(Object.keys(result).length > 0); return result;
}
