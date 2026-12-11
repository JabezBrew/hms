const ids = Array.from({ length: 6 }, (_, index) => `74444444-4444-4444-8444-00000000000${index + 1}`);
export const [panelId, retainedTest, newTest, actorId, requestId, revisionId] = ids;
export const stamp = '2026-12-10T08:30:00.123456Z';
export const panel = { id: panelId, code: 'SYN-PANEL', name: 'Synthetic panel', is_active: true,
  is_system_default: true, is_facility_modified: false, version: '9007199254740993', membership_generation: '3', updated_at: stamp, catalog_changed_at: null };
export const oldMember = { facts: { id: retainedTest, code: 'SYN-OLD', name: 'Synthetic retained test', category: null,
  specimen_type: 'Synthetic specimen', result_unit: null, is_active: false, version: '7' }, facts_digest: 'a'.repeat(64) };
export const newMember = { facts: { ...oldMember.facts, id: newTest, code: 'SYN-NEW', name: 'Synthetic new test',
  is_active: true, version: '9' }, facts_digest: 'b'.repeat(64) };
export const baseline = { schema_version: 1, panel, baseline_test_ids: [retainedTest], desired_test_ids: [retainedTest],
  added_test_ids: [], removed_test_ids: [], retained_test_ids: [retainedTest], members: [oldMember], review_digest: 'c'.repeat(64), observed_at: stamp };
export const proposal = { ...baseline, desired_test_ids: [newTest], added_test_ids: [newTest], removed_test_ids: [retainedTest],
  retained_test_ids: [], members: [oldMember, newMember], review_digest: 'd'.repeat(64) };
