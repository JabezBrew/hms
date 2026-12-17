// Explicit modeled observation/clock preconditions, never authentication proof.
import { expect, it, vi } from 'vitest';
import { bindServerClock } from '@/shared/lib/serverClock';
import { modelNetworkBudget } from '@/tests/networkClockModel';
import { verificationCredentialBudget, verificationReadAccess } from '../useVerificationAccess';
import { orderVerificationHint, resultVerificationHint } from '../hints';
import { integrationResult, orderId } from './integration-fixtures';
const admitted = vi.hoisted(() => new WeakSet());
vi.mock('../../ordered-definition/readScope', () => ({ observationAdmitted: value => Boolean(value && admitted.has(value)), useObservationScope: vi.fn(), readObservation: vi.fn() }));
function credential({ age = 1000, span = 6000, token = 5000 } = {}) {
  const start = Date.parse('2026-12-17T12:00:00Z');
  const value = { password_verified_at: new Date(start).toISOString(),
    password_fresh_until: new Date(start + span).toISOString(), assurance: { method: null } };
  bindServerClock(value, { database: BigInt(start + age) * 1000000n, assertResponse() {},
    tokenRemaining: () => token, remaining: deadline => Date.parse(deadline) - start - age });
  admitted.add(value);
  return value;
}
it('requires actual attached clock and admission rather than copied credential flags', () => {
  const proof = credential(); expect(verificationCredentialBudget(proof)).toBe(5000);
  const copy = { ...proof }; admitted.add(copy); expect(verificationCredentialBudget(copy)).toBe(0);
  const raw = { password_fresh_until: proof.password_fresh_until, assurance: { ...proof.assurance } }; admitted.add(raw); expect(verificationCredentialBudget(raw)).toBe(0);
});
it.each([{ age: -1 }, { age: 6000 }, { span: 900001 }, { token: 0 }])('rejects invalid or expired password and token evidence %j', options => {
  expect(verificationCredentialBudget(credential(options))).toBe(0);
});
it('requires current demographic/laboratory/session/network access without a clinical-role shortcut', () => {
  const user = { id: 'synthetic-actor', role: 'staff', accessContext: { facility_id: 'synthetic-facility', active_profile: 'hospital', features: ['laboratory'], patient_visibility: ['demographics'] }, adminAccess: { capabilities: ['laboratory.result.verify', 'patient.demographics.view'] } };
  const budget = { remaining: 1000, localRemaining: 1000, checking: false }, network = { networkConfirmed: true, canRead: true, networkDecision: modelNetworkBudget({ access_allowed: true, classification: 'onsite', policy_version: 1 }) };
  expect(verificationReadAccess(user, true, budget, network)).toBe(true);
  expect(verificationReadAccess(user, false, budget, network)).toBe(false);
  expect(verificationReadAccess(user, true, { ...budget, localRemaining: 0 }, network)).toBe(false);
  expect(verificationReadAccess({ ...user, adminAccess: { capabilities: ['laboratory.result.verify'] } }, true, budget, network)).toBe(false);
  expect(verificationReadAccess(user, true, budget, { ...network, networkDecision: { ...network.networkDecision } })).toBe(false);
});
it('preserves individual eligibility while the whole order is blocked by an off-page own entry', () => {
  const result = integrationResult({ order_verification_eligibility: 'own_entry' }); admitted.add(result);
  expect(resultVerificationHint(result)).toEqual({ current: true, rule: 'eligible' });
  expect(orderVerificationHint(orderId, [result])).toEqual({ current: true, rule: 'own_entry' });
});
it('does not synthesize unavailable facts from missing, contradictory or unadmitted grouped observations', () => {
  const first = integrationResult(), second = integrationResult({ order_verification_eligibility: 'own_entry' }); admitted.add(first); admitted.add(second);
  expect(orderVerificationHint(orderId, [first, second])).toEqual({ current: false });
  const missing = { ...first }; delete missing.verification_eligibility; admitted.add(missing);
  expect(resultVerificationHint(missing)).toEqual({ current: false });
  expect(orderVerificationHint(orderId, [{ ...first }])).toEqual({ current: false });
});
