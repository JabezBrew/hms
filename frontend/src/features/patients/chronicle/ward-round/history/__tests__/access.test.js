// Explicit modeled clock preconditions; this is not native authority evidence.
import { expect, it } from 'vitest';
import { modelNetworkBudget } from '@/tests/networkClockModel';
import { canReadHistory } from '../useHistoryAccess';
import { historyKeys } from '../keys';
import { actorId, patientId, roundId } from './fixtures';

function context() {
  return { user: { id: actorId, role: 'staff', adminAccess: { capabilities: ['clinical_documentation.view'] }, accessContext: { features: ['patients', 'encounters'], patient_visibility: ['full_clinical'] } },
    permissions: { can_view_full_clinical: true }, sessionReady: true, budget: { remaining: 1000, localRemaining: 1000, checking: false },
    network: { networkConfirmed: true, canRead: true, isReadOnly: true, networkDecision: modelNetworkBudget({ access_allowed: true, read_only: true, classification: 'onsite', policy_version: 1 }) },
  };
}
it('admits an ordinary read-only clinical reader without management or laboratory privilege', () => {
  expect(canReadHistory(context())).toBe(true);
});
it.each(['patient-feature', 'encounter-feature', 'view', 'visibility', 'patient-proof', 'network', 'session', 'clock', 'idle', 'checking'])('fails closed after %s proof is absent', reason => {
  const value = context();
  if (reason === 'patient-feature') value.user.accessContext.features = ['encounters'];
  if (reason === 'encounter-feature') value.user.accessContext.features = ['patients'];
  if (reason === 'view') value.user.adminAccess.capabilities = ['clinical_documentation.manage', 'laboratory.order.manage'];
  if (reason === 'visibility') value.user.accessContext.patient_visibility = ['demographics'];
  if (reason === 'patient-proof') value.permissions = null;
  if (reason === 'network') value.network.networkConfirmed = false;
  if (reason === 'session') value.sessionReady = false;
  if (reason === 'clock') value.budget.remaining = 0;
  if (reason === 'idle') value.budget.localRemaining = 0;
  if (reason === 'checking') value.budget.checking = true;
  expect(canReadHistory(value)).toBe(false);
});
it('does not accept a copied network decision with no actual clock observation', () => {
  const value = context(); value.network.networkDecision = { ...value.network.networkDecision };
  expect(canReadHistory(value)).toBe(false);
});
it('uses opaque patient and round query identities only', () => {
  const encoded = JSON.stringify(historyKeys.detail('sanitized-authority-scope', patientId, roundId));
  expect(encoded).not.toContain(patientId); expect(encoded).not.toContain(roundId);
});
