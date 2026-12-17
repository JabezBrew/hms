import { afterEach, expect, it, vi } from 'vitest';
import { clockGeneration, recordServerClockResponse } from '@/shared/lib/serverClock';
import { observeAssurance, passwordProofBudget } from '../clock';
import { clockObservation, clockToken, databaseNow } from './clock-fixtures';

afterEach(() => vi.restoreAllMocks());

function proof(age) {
  const session = clockToken();
  const value = {
    auth_clock: clockObservation(),
    assurance: session.user.auth_security.session_assurance,
    password_verified_at: new Date(databaseNow - age).toISOString(),
    password_fresh_until: new Date(databaseNow - age + 900_000).toISOString(),
  };
  recordServerClockResponse(value, {
    started: 0, generation: clockGeneration(), token: session.access_token,
    current: () => true, method: 'GET', path: '/api/v2/auth/assurance',
  });
  return observeAssurance(value);
}

it('expires at the original password deadline even with a renewed access token', () => {
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
  const value = proof(899_000);
  expect(passwordProofBudget(value)).toBe(1000);
  clock.mockReturnValue(1000);
  expect(passwordProofBudget(value)).toBe(0);
  expect(passwordProofBudget(proof(900_000))).toBe(0);
});

it('bounds confirmation by token lifetime and rejects missing or malformed proof', () => {
  vi.spyOn(performance, 'now').mockReturnValue(0);
  const value = proof(0);
  expect(passwordProofBudget(value)).toBe(600_000);
  expect(passwordProofBudget({ ...value })).toBe(0);
  expect(passwordProofBudget(null)).toBe(0);
  value.password_fresh_until = new Date(databaseNow + 900_001).toISOString();
  expect(passwordProofBudget(value)).toBe(0);
  value.password_verified_at = new Date(databaseNow + 1).toISOString();
  expect(passwordProofBudget(value)).toBe(0);
});
