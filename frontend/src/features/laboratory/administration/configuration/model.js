import { exact, inputDigest, same, validId } from '../model';
import { code, normalizeCatalogText, version } from '../definitions/model';
import { isPanelDefinition } from '../membership/model';

export const actions = Object.freeze({
  create_panel: 'Create panel',
  correct_panel_name: 'Rename panel',
  correct_test_turnaround: 'Change turnaround estimate',
});
const TURNAROUND = ['id', 'code', 'name', 'is_system_default', 'is_facility_modified', 'version', 'turnaround_hours', 'catalog_changed_at'];
const RECEIPT = ['client_request_id', 'input_digest', 'reviewed_input', 'revision'];
const REVISION = ['id', 'subject_id', 'before', 'after', 'changed', 'recorded_at', 'recorded_by_user_id'];
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const uuid = value => validId(value) && value === value.toLowerCase();
const hoursValid = value => value === null || (Number.isInteger(value) && value >= 1 && value <= 2147483647);
const actionKind = action => action === 'correct_test_turnaround' ? 'test_turnaround' : 'panel';
const availableEvidence = condition => { if (!condition) throw new Error('The catalog configuration could not be confirmed. Refresh and review again.'); };

export function hoursInput(value) {
  if (!/^[0-9]{1,10}$/.test(value) || !hoursValid(Number(value))) throw new Error('Enter a positive whole number of hours up to 2,147,483,647.');
  return Number(value);
}
function normalize(action, subjectId, body) {
  const base = ['client_request_id', 'reason'];
  const fields = {
    create_panel: ['code', 'name', 'is_active'],
    correct_panel_name: ['expected_version', 'name'],
    correct_test_turnaround: ['expected_version', 'turnaround_hours'],
  }[action];
  availableEvidence(fields && exact(body, [...base, ...fields]) && uuid(body.client_request_id));
  const reason = normalizeCatalogText(body.reason, 1000, 4000, 'a reason');
  if (action === 'create_panel') {
    availableEvidence(typeof body.is_active === 'boolean');
    return { action, input: { ...body, code: code(body.code), name: normalizeCatalogText(body.name, 255, 1020, 'a panel name'), reason } };
  }
  availableEvidence(uuid(subjectId) && version(body.expected_version));
  if (action === 'correct_panel_name') {
    return { action, subject_id: subjectId, input: { ...body, name: normalizeCatalogText(body.name, 255, 1020, 'a panel name'), reason } };
  }
  availableEvidence(hoursValid(body.turnaround_hours));
  return { action, subject_id: subjectId, input: { ...body, reason } };
}
export function reviewedConfiguration(value) {
  const create = value?.action === 'create_panel';
  availableEvidence(exact(value, create ? ['action', 'input'] : ['action', 'subject_id', 'input']));
  availableEvidence(same(value, normalize(value.action, value.subject_id, value.input)));
  return value;
}
export function configurationState(kind, value, id) {
  availableEvidence(uuid(id) && (kind === 'panel' ? isPanelDefinition(value, id)
    : kind === 'test_turnaround' && exact(value, TURNAROUND) && value.id === id && version(value.version)
      && ['code', 'name'].every(field => typeof value[field] === 'string')
      && ['is_system_default', 'is_facility_modified'].every(field => typeof value[field] === 'boolean')
      && hoursValid(value.turnaround_hours) && (value.catalog_changed_at === null || timestamp(value.catalog_changed_at))));
  return { kind, definition: value };
}
export async function prepareConfiguration(action, before, body, actorId) {
  availableEvidence(uuid(actorId));
  const input = normalize(action, before?.definition.id, body);
  if (action !== 'create_panel') {
    const { definition } = configurationState(actionKind(action), before?.definition, input.subject_id);
    availableEvidence(input.input.expected_version === definition.version);
  } else availableEvidence(before === null);
  return { actorId, input, before, digest: await inputDigest(input) };
}
function checkedState(value, kind, id) {
  availableEvidence(exact(value, ['kind', 'definition']) && value.kind === kind);
  return configurationState(kind, value.definition, id).definition;
}
export function configurationReceipt(value, { requestId, actorId, command = null }) {
  availableEvidence(exact(value, RECEIPT) && value.client_request_id === requestId && uuid(requestId)
    && typeof value.input_digest === 'string' && /^[0-9a-f]{64}$/.test(value.input_digest));
  const { action, subject_id: target, input } = reviewedConfiguration(value.reviewed_input);
  const { revision } = value;
  availableEvidence(input.client_request_id === requestId && exact(revision, REVISION) && uuid(revision.id)
    && uuid(revision.subject_id) && uuid(actorId) && revision.recorded_by_user_id === actorId
    && timestamp(revision.recorded_at) && typeof revision.changed === 'boolean');
  const kind = actionKind(action), after = checkedState(revision.after, kind, revision.subject_id);
  if (command) availableEvidence(command.digest === value.input_digest && same(command.input, value.reviewed_input) && same(command.before, revision.before));
  if (action === 'create_panel') {
    availableEvidence(revision.before === null && revision.changed && after.version === '1' && after.membership_generation === '0'
      && after.code === input.code && after.name === input.name && after.is_active === input.is_active
      && !after.is_system_default && !after.is_facility_modified && after.catalog_changed_at === null);
    return value;
  }
  availableEvidence(target === revision.subject_id);
  const before = checkedState(revision.before, kind, target);
  const edited = kind === 'panel' ? 'name' : 'turnaround_hours';
  const changed = before[edited] !== input[edited];
  availableEvidence(before.version === input.expected_version && revision.changed === changed);
  const expected = changed ? { ...before, [edited]: input[edited], version: String(BigInt(before.version) + 1n),
    is_facility_modified: before.is_facility_modified || before.is_system_default, catalog_changed_at: after.catalog_changed_at,
    ...(kind === 'panel' ? { updated_at: after.catalog_changed_at } : {}) } : before;
  availableEvidence((!changed || timestamp(after.catalog_changed_at)) && same(expected, after));
  return value;
}
export async function verifyConfigurationReceipt(value, expected) {
  const receipt = configurationReceipt(value, expected);
  availableEvidence(receipt.input_digest === await inputDigest(receipt.reviewed_input));
  return receipt;
}
