import { expect, it } from 'vitest';
import { wardRoundHistory } from '../model';
import { historicalRound, patientId, roundId, historicalAdmissionId, selectedAdmissionId, ids } from './fixtures';

const target = { patientId, roundId };
it('reads historical admission A independently of selected admission B without admitting editor or command data', () => {
  const value = historicalRound({ payload: 'Synthetic unrelated content' });
  const read = wardRoundHistory(value, { ...target, admissionId: selectedAdmissionId });
  expect(read.admissionId).toBe(historicalAdmissionId);
  expect(read).not.toHaveProperty('actions'); expect(read).not.toHaveProperty('payload');
  expect(Object.isFrozen(read)).toBe(true); expect(Object.isFrozen(read.sections)).toBe(true);
});
it.each([null, '', '  \n '])('preserves the exact saved narrative %j without reconstructing it', narrative => {
  expect(wardRoundHistory(historicalRound({ rendered_note: narrative }), target).narrative).toBe(narrative);
});
it('retains absent signer attribution and exact structured text', () => {
  const value = historicalRound({ signed_by_user_id: null }); value.note_sections.plan = '  Synthetic exact text\n';
  const read = wardRoundHistory(value, target);
  expect(read.signedByUserId).toBeNull(); expect(read.sections.plan).toBe('  Synthetic exact text\n');
});
it('projects saved result titles in server order and excludes extra fields', () => {
  const artifacts = [
    { resource_type: 'nursing_task', resource_id: ids[6], title: 'Second title alphabetically', payload: 'Synthetic unrelated content' },
    { resource_type: 'lab_order', resource_id: ids[7], title: 'First title alphabetically' },
  ];
  const read = wardRoundHistory(historicalRound({ artifacts }), target);
  expect(read.artifacts).toEqual(artifacts.map(artifact => ({ key: `${artifact.resource_type}:${artifact.resource_id}`, title: artifact.title })));
  expect(Object.isFrozen(read.artifacts)).toBe(true);
  expect(Object.isFrozen(read.artifacts[0])).toBe(true);
});
it.each([
  { id: ids[6] }, { patient_id: ids[6] }, { admission_case_id: '' }, { status: 'draft' },
  { signed_at: null }, { signed_at: '2026-02-30T08:30:00Z' }, { signed_at: 'yesterday' },
  { signed_by_user_id: 'unknown' }, { created_at: null }, { updated_at: '1' },
  { version: 0 }, { version: Number.MAX_SAFE_INTEGER + 1 }, { rendered_note: 42 }, { note_sections: null },
  { permissions: { ...historicalRound().permissions, can_view: false } },
  { permissions: { ...historicalRound().permissions, read_only: false } },
  { permissions: { ...historicalRound().permissions, can_commit: true } },
  { permissions: { ...historicalRound().permissions, can_order_labs: true } },
  { artifacts: null }, { artifacts: [{ resource_id: ids[6], resource_type: 'nursing_task', title: 10 }] },
])('rejects mismatched, malformed or writable historical evidence %j', changes => {
  expect(() => wardRoundHistory(historicalRound(changes), target)).toThrow('could not be confirmed');
});
it('requires explicit nullable sections and string readiness notes', () => {
  const value = historicalRound(); delete value.note_sections.examination;
  expect(() => wardRoundHistory(value, target)).toThrow();
  value.note_sections.examination = null; value.note_sections.clinical_readiness_blockers = [null];
  expect(() => wardRoundHistory(value, target)).toThrow();
});
