import { exact, inputDigest, normalizeReason, same, validId } from '../model';

export const MAX_PANEL_MEMBERS = 500;
const MAX_REVISION = 9223372036854775807n;
const PANEL = ['id', 'code', 'name', 'is_active', 'is_system_default', 'is_facility_modified', 'version', 'membership_generation', 'updated_at', 'catalog_changed_at'];
const FACTS = ['id', 'code', 'name', 'category', 'specimen_type', 'result_unit', 'is_active', 'version'];
const PREVIEW = ['schema_version', 'panel', 'baseline_test_ids', 'desired_test_ids', 'added_test_ids', 'removed_test_ids', 'retained_test_ids', 'members', 'review_digest', 'observed_at'];
const REQUEST = ['client_request_id', 'expected_panel_version', 'expected_membership_generation', 'baseline_test_ids', 'desired_test_ids', 'member_fences', 'review_digest', 'reason'];
const REVISION = ['id', 'reviewed', 'resulting_panel', 'recorded_at', 'recorded_by_user_id', 'changed'];
const HISTORY = ['id', 'recorded_at', 'before_version', 'after_version', 'added_count', 'removed_count', 'changed'];
const instant = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const nullableText = value => value === null || typeof value === 'string';
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const uuid = value => validId(value) && value === value.toLowerCase();
const revision = (value, zero = false) => typeof value === 'string' && /^(0|[1-9]\d{0,18})$/.test(value)
  && (zero || value !== '0') && BigInt(value) <= MAX_REVISION;
const orderedIds = (values, limit = MAX_PANEL_MEMBERS) => Array.isArray(values) && values.length <= limit
  && values.every((id, index) => uuid(id) && (index === 0 || values[index - 1] < id));
const unavailable = () => new Error('The panel membership could not be confirmed. Refresh and review again.');

function panel(value, id) {
  return exact(value, PANEL) && uuid(value.id) && value.id === id
    && ['code', 'name'].every(key => typeof value[key] === 'string')
    && ['is_active', 'is_system_default', 'is_facility_modified'].every(key => typeof value[key] === 'boolean')
    && revision(value.version) && revision(value.membership_generation, true) && instant(value.updated_at)
    && (value.catalog_changed_at === null || instant(value.catalog_changed_at));
}
export { panel as isPanelDefinition };

function member(value) {
  const facts = value?.facts;
  return exact(value, ['facts', 'facts_digest']) && digest(value.facts_digest) && exact(facts, FACTS) && uuid(facts.id)
    && ['code', 'name', 'specimen_type'].every(key => typeof facts[key] === 'string')
    && nullableText(facts.category) && nullableText(facts.result_unit)
    && typeof facts.is_active === 'boolean' && revision(facts.version);
}

function differences(baseline, desired) {
  const before = new Set(baseline), after = new Set(desired);
  return { added: desired.filter(id => !before.has(id)), removed: baseline.filter(id => !after.has(id)),
    retained: desired.filter(id => before.has(id)), union: [...new Set([...baseline, ...desired])].sort() };
}

export function membershipPreview(value, panelId, input = null) {
  if (!exact(value, PREVIEW) || value.schema_version !== 1 || !panel(value.panel, panelId)
    || !orderedIds(value.baseline_test_ids) || !orderedIds(value.desired_test_ids) || !instant(value.observed_at)
    || !digest(value.review_digest) || !Array.isArray(value.members) || value.members.length > 2 * MAX_PANEL_MEMBERS) throw unavailable();
  const { added, removed, retained, union } = differences(value.baseline_test_ids, value.desired_test_ids);
  const addedIds = new Set(added);
  if (!same(value.added_test_ids, added) || !same(value.removed_test_ids, removed) || !same(value.retained_test_ids, retained)
    || value.members.length !== union.length || !value.members.every((row, index) => member(row) && row.facts.id === union[index]
      && (!addedIds.has(row.facts.id) || row.facts.is_active))) throw unavailable();
  if (input?.mode === 'current' && !same(value.baseline_test_ids, value.desired_test_ids)) throw unavailable();
  if (input?.mode === 'proposed' && (value.panel.version !== input.expected_panel_version
    || value.panel.membership_generation !== input.expected_membership_generation || !same(value.desired_test_ids, input.desired_test_ids))) throw unavailable();
  return value;
}

export function proposedMembership(baseline, ids) {
  const desired = [...ids].sort();
  if (!orderedIds(desired)) throw unavailable();
  return { mode: 'proposed', expected_panel_version: baseline.panel.version,
    expected_membership_generation: baseline.panel.membership_generation, desired_test_ids: desired };
}

export function membershipCommand(review, rawReason, requestId) {
  membershipPreview(review, review?.panel?.id);
  if (!uuid(requestId)) throw unavailable();
  return { client_request_id: requestId, expected_panel_version: review.panel.version,
    expected_membership_generation: review.panel.membership_generation, baseline_test_ids: [...review.baseline_test_ids],
    desired_test_ids: [...review.desired_test_ids], member_fences: review.members.map(({ facts, facts_digest }) => ({ id: facts.id, version: facts.version, facts_digest })),
    review_digest: review.review_digest, reason: normalizeReason(rawReason) };
}

export const membershipInputDigest = (panelId, input) => inputDigest({ panel_id: panelId, input });

export function membershipRevision(value, { panelId, revisionId = null, actorId = null }) {
  if (!exact(value, REVISION) || !uuid(value.id) || (revisionId && value.id !== revisionId)
    || !uuid(value.recorded_by_user_id) || (actorId && value.recorded_by_user_id !== actorId) || !instant(value.recorded_at)
    || typeof value.changed !== 'boolean' || !panel(value.resulting_panel, panelId)) throw unavailable();
  const reviewed = membershipPreview(value.reviewed, panelId);
  const old = reviewed.panel, after = value.resulting_panel;
  const diff = BigInt(reviewed.added_test_ids.length + reviewed.removed_test_ids.length);
  const changed = diff > 0n;
  const modification = old.is_system_default && !old.is_facility_modified ? 1n : 0n;
  if (value.changed !== changed || (!changed && !same(old, after)) || (changed
    && (BigInt(after.version) !== BigInt(old.version) + diff + modification
      || BigInt(after.membership_generation) !== BigInt(old.membership_generation) + diff
      || after.is_facility_modified !== (old.is_facility_modified || old.is_system_default)
      || !['id', 'name', 'code', 'is_active', 'is_system_default'].every(key => old[key] === after[key])))) throw unavailable();
  return value;
}

export function membershipReceipt(value, { requestId, actorId, panelId = value?.revision?.reviewed?.panel?.id, body = null, expectedDigest = null, reviewed = null }) {
  if (!exact(value, ['client_request_id', 'input_digest', 'reviewed_input', 'revision']) || !uuid(requestId) || value.client_request_id !== requestId
    || !uuid(actorId) || !digest(value.input_digest) || (expectedDigest && value.input_digest !== expectedDigest)) throw unavailable();
  const saved = membershipRevision(value.revision, { panelId, actorId });
  const input = value.reviewed_input;
  if (!exact(input, REQUEST) || !same(input, membershipCommand(saved.reviewed, input.reason, requestId)) || (body && !same(input, body))) throw unavailable();
  if (reviewed && !same({ ...saved.reviewed, observed_at: null }, { ...reviewed, observed_at: null })) throw unavailable();
  return value;
}

export async function verifyMembershipReceipt(value, expected) {
  const receipt = membershipReceipt(value, expected);
  const computed = await membershipInputDigest(receipt.revision.reviewed.panel.id, receipt.reviewed_input);
  if (computed !== receipt.input_digest) throw unavailable();
  return receipt;
}

export function membershipHistory(value) {
  if (!exact(value, ['data', 'page', 'meta']) || !exact(value.page, ['has_next', 'next_cursor', 'limit'])
    || !Number.isSafeInteger(value.page.limit) || value.page.limit < 1 || value.page.limit > 100
    || typeof value.page.has_next !== 'boolean' || (value.page.has_next ? typeof value.page.next_cursor !== 'string' || !value.page.next_cursor : value.page.next_cursor !== null)
    || !Array.isArray(value.data) || value.data.length > value.page.limit || !value.data.every(row => exact(row, HISTORY)
      && uuid(row.id) && instant(row.recorded_at) && revision(row.before_version) && revision(row.after_version)
      && [row.added_count, row.removed_count].every(count => Number.isSafeInteger(count) && count >= 0 && count <= MAX_PANEL_MEMBERS)
      && row.changed === (row.added_count + row.removed_count > 0)
      && (row.changed ? BigInt(row.after_version) > BigInt(row.before_version) : row.after_version === row.before_version))
    || new Set(value.data.map(row => row.id)).size !== value.data.length) throw unavailable();
  return value;
}
