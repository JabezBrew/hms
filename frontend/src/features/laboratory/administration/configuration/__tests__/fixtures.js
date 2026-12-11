import { inputDigest } from '../../model';
import { panelId, testId } from '../../__tests__/fixtures';

const at = '2026-11-06T12:00:00.211003Z';
export function configuredState(kind) {
  const panel = kind === 'panel';
  const definition = { id: panel ? panelId : testId, code: panel ? 'SYNTH_PANEL' : 'SYNTH_TEST', name: panel ? 'Synthetic panel' : 'Synthetic test',
    is_system_default: true, is_facility_modified: false, version: '9007199254740993', catalog_changed_at: null,
    ...(panel ? { is_active: true, membership_generation: '1', updated_at: at } : { turnaround_hours: 12 }) };
  return { kind, definition };
}

export async function configurationResult(action, body, actorId) {
  const create = action === 'create_panel', kind = action === 'correct_test_turnaround' ? 'test_turnaround' : 'panel';
  const subject = configuredState(kind);
  const before = create ? null : subject;
  const reviewed = create ? { action, input: body } : { action, subject_id: subject.definition.id, input: body };
  const fields = kind === 'panel' ? { name: body.name } : { turnaround_hours: body.turnaround_hours };
  const changed = create || Object.entries(fields).some(([key, value]) => value !== before.definition[key]);
  const definition = create ? { ...subject.definition, ...fields, code: body.code, is_active: body.is_active,
    version: '1', membership_generation: '0', is_system_default: false }
    : changed ? { ...subject.definition, ...fields, version: String(BigInt(subject.definition.version) + 1n),
      is_facility_modified: true, catalog_changed_at: at, ...(kind === 'panel' ? { updated_at: at } : {}) } : subject.definition;
  return { client_request_id: body.client_request_id, input_digest: await inputDigest(reviewed), reviewed_input: reviewed,
    revision: { id: '05205205-0000-4000-8000-052052052052', subject_id: definition.id, before, after: { kind, definition },
      changed, recorded_at: at, recorded_by_user_id: actorId } };
}
