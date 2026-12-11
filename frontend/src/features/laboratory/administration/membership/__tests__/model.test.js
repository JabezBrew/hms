import { webcrypto } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { membershipCommand, membershipInputDigest, membershipPreview, proposedMembership, verifyMembershipReceipt } from '../model';
import { actorId, baseline, newTest, oldMember, panel, panelId, proposal, requestId, retainedTest, revisionId, stamp } from './fixtures';

it('binds the complete proposed membership and all source fences to the exact server version', () => {
  const input = proposedMembership(baseline, [newTest]);
  expect(input).toEqual({ mode: 'proposed', expected_panel_version: '9007199254740993', expected_membership_generation: '3', desired_test_ids: [newTest] });
  expect(membershipPreview(proposal, panelId, input)).toBe(proposal);
  expect(membershipCommand(proposal, '  Synthetic correction\u00a0', requestId)).toEqual({ client_request_id: requestId,
    expected_panel_version: '9007199254740993', expected_membership_generation: '3', baseline_test_ids: [retainedTest], desired_test_ids: [newTest],
    member_fences: proposal.members.map(({ facts, facts_digest }) => ({ id: facts.id, version: facts.version, facts_digest })),
    reason: 'Synthetic correction', review_digest: proposal.review_digest });
});

it('accepts explicit empty membership and retains an inactive baseline test when selected', () => {
  expect(proposedMembership(baseline, []).desired_test_ids).toEqual([]);
  expect(membershipPreview(baseline, panelId, { mode: 'current' })).toBe(baseline);
  expect(membershipCommand(baseline, 'Record review', requestId).desired_test_ids).toEqual([retainedTest]);
});

it.each([
  { desired_test_ids: [newTest, newTest] }, { members: [oldMember] }, { retained_test_ids: [retainedTest] },
  { added_test_ids: [] }, { review_digest: 'missing' }, { panel: { ...panel, membership_generation: 4 } },
  { members: [oldMember, { ...oldMember, facts: { ...oldMember.facts, id: newTest } }] },
])('rejects incomplete and contradictory review evidence', changes => {
  expect(() => membershipPreview({ ...proposal, ...changes }, panelId)).toThrow('could not be confirmed');
});

it('validates the original owner, exact reviewed input, and canonical command digest', async () => {
  vi.stubGlobal('crypto', webcrypto);
  try {
    const body = membershipCommand(proposal, 'Synthetic reason', requestId);
    const digest = await membershipInputDigest(panelId, body);
    const receipt = { client_request_id: requestId, reviewed_input: body, input_digest: digest,
      revision: { id: revisionId, reviewed: proposal, resulting_panel: { ...panel, version: '9007199254740996', membership_generation: '5',
        is_facility_modified: true, catalog_changed_at: stamp }, changed: true, recorded_by_user_id: actorId, recorded_at: stamp } };
    await expect(verifyMembershipReceipt(receipt, { requestId, actorId, panelId, body })).resolves.toBe(receipt);
    await expect(verifyMembershipReceipt({ ...receipt, input_digest: 'e'.repeat(64) }, { requestId, actorId })).rejects.toThrow();
    await expect(verifyMembershipReceipt(receipt, { requestId, actorId: retainedTest })).rejects.toThrow();
    await expect(verifyMembershipReceipt({ ...receipt, reviewed_input: { ...body, reason: 'Different' } }, { requestId, actorId, body })).rejects.toThrow();
  } finally { vi.unstubAllGlobals(); }
});
