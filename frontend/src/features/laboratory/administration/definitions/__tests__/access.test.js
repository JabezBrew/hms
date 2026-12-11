import { expect, it } from 'vitest';
import { ordinaryDefinitionBudget } from '../access';
it.each([null, {}, { password_fresh_until: '2099-01-01T00:00:00Z', auth_clock: { database_observed_at: '2026-11-05T12:00:00Z' } }])('never invents an ordinary credential budget from an unadmitted object %j', value => {
  expect(ordinaryDefinitionBudget(value)).toBe(0);
});
