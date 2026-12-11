// Authored contract-unit controls. No native producer/authorization claim.
import { describe, expect, it } from 'vitest';
import { decodeOrderVerification, decodeResultVerification, decodeVerificationDetail, validateVerificationWriteResponse, verificationRuleCopy, verificationTarget } from '../model';

const resultId = '29292929-0000-4000-8000-000000000001';
const orderId = '29292929-0000-4000-8000-000000000002';
const otherId = '29292929-0000-4000-8000-000000000003';
const row = (rule = 'eligible', orderRule = rule === 'own_entry' ? 'own_entry' : rule === 'unavailable' ? 'unavailable' : 'eligible') => ({ id: resultId, order_id: orderId,
  verification_eligibility: rule, order_verification_eligibility: orderRule,
  status: rule === 'already_verified' ? 'verified' : 'entered',
  verified_at: rule === 'already_verified' ? '2026-11-04T12:00:00Z' : null });

describe('viewer verification rule contract', () => {
  it.each(['eligible', 'own_entry', 'already_verified', 'unavailable'])('decodes the explicit per-result %s state', rule => {
    expect(decodeResultVerification(row(rule)).rule).toBe(rule);
  });

  it.each(['eligible', 'own_entry', 'no_pending_results', 'unavailable'])('decodes the exact order %s state separately', rule => {
    expect(decodeOrderVerification({ id: orderId, order_verification_eligibility: rule })).toEqual({ id: orderId, rule });
  });

  it.each([undefined, null, true, 'other_staff', {}, []])('rejects missing or unknown current enum values: %s', value => {
    expect(() => decodeResultVerification({ ...row(), verification_eligibility: value })).toThrow();
    expect(() => decodeResultVerification({ ...row(), order_verification_eligibility: value })).toThrow();
  });

  it('requires own properties and keeps malformed transport distinct from typed unavailable', () => {
    const inherited = Object.create(row());
    expect(() => decodeResultVerification(inherited)).toThrow();
    const missing = row(); delete missing.order_verification_eligibility;
    expect(() => decodeResultVerification(missing)).toThrow();
    expect(decodeResultVerification(row('unavailable')).rule).toBe('unavailable');
  });

  it('uses the writer pending rule, independently of the compatibility status alias', () => {
    expect(decodeResultVerification({ ...row(), status: 'verified', is_verified: true }).rule).toBe('eligible');
    expect(() => decodeResultVerification({ ...row(), verified_at: '2026-11-04T12:00:00Z' })).toThrow();
    expect(() => decodeResultVerification({ ...row('already_verified'), verified_at: null })).toThrow();
  });

  it('accepts server NULL-entrant policy without requesting or inferring an entrant identity', () => {
    const decoded = decodeResultVerification(row());
    expect(Object.keys(decoded).sort()).toEqual(['id', 'orderId', 'orderRule', 'rule']);
    expect(decoded.rule).toBe('eligible');
  });

  it('keeps an eligible individual usable when an off-page own entry blocks the whole order', () => {
    const decoded = decodeResultVerification(row('eligible', 'own_entry'));
    expect(decoded.rule).toBe('eligible'); expect(decoded.orderRule).toBe('own_entry');
    expect(verificationRuleCopy('order', decoded.orderRule)).toMatch(/pending result in this order/);
  });

  it('never treats no pending results as proof that all required tests are complete', () => {
    expect(verificationRuleCopy('order', 'no_pending_results')).toMatch(/does not mean every ordered test has a result/);
  });

  it('binds exact detail to the reviewed target instead of trusting a visible group', () => {
    const target = verificationTarget('order', orderId);
    expect(decodeVerificationDetail(target, { id: orderId, order_verification_eligibility: 'own_entry' }).rule).toBe('own_entry');
    expect(() => decodeVerificationDetail(target, { id: otherId, order_verification_eligibility: 'eligible' })).toThrow();
    expect(() => decodeVerificationDetail(verificationTarget('result', resultId), { ...row(), id: otherId })).toThrow();
    expect(() => verificationTarget('group', orderId)).toThrow();
  });

  it.each([
    ['eligible', 'no_pending_results'], ['eligible', 'unavailable'],
    ['own_entry', 'eligible'], ['own_entry', 'no_pending_results'], ['own_entry', 'unavailable'],
    ['already_verified', 'unavailable'],
    ['unavailable', 'eligible'], ['unavailable', 'own_entry'], ['unavailable', 'no_pending_results'],
  ])('rejects contradictory same-statement rule pair %s/%s', (rule, orderRule) => {
    expect(() => decodeResultVerification(row(rule, orderRule))).toThrow();
  });

  it.each(['eligible', 'own_entry', 'no_pending_results'])('allows a verified row with remaining aggregate state %s', orderRule => {
    expect(decodeResultVerification(row('already_verified', orderRule)).orderRule).toBe(orderRule);
  });

  it.each(['not-an-instant', '2026-02-30T12:00:00Z', '2025-02-29T12:00:00Z', '2026-11-04T24:00:00Z', '2026-11-04T12:00:00+25:00'])('rejects malformed verified instant %s', verified_at => {
    expect(() => decodeResultVerification({ ...row('already_verified'), verified_at })).toThrow();
  });

  it('accepts a valid leap day and fractional UTC instant without making it an authority clock', () => {
    expect(decodeResultVerification({ ...row('already_verified'), verified_at: '2024-02-29T12:00:00.123456789Z' }).rule).toBe('already_verified');
  });

  it('requires an exact saved single-result observation before transport acknowledgment', () => {
    const target = verificationTarget('result', resultId);
    expect(validateVerificationWriteResponse(target, { data: row('already_verified') })).toBeUndefined();
    expect(() => validateVerificationWriteResponse(target, { data: row('eligible') })).toThrow();
    expect(() => validateVerificationWriteResponse(target, { data: { ...row('already_verified'), id: otherId } })).toThrow();
    const missingRule = row('already_verified'); delete missingRule.order_verification_eligibility;
    expect(() => validateVerificationWriteResponse(target, { data: missingRule })).toThrow();
  });

  it('keeps valid whole-order success count-only without inventing a state receipt', () => {
    const target = verificationTarget('order', orderId);
    for (const verified_count of [0, 1, 500]) {
      const response = { data: { verified_count, message: 'Synthetic verification summary' } };
      expect(validateVerificationWriteResponse(target, response)).toBeUndefined();
      expect(Object.keys(response.data).sort()).toEqual(['message', 'verified_count']);
    }
  });

  it('confirms a real saved single outcome independently of unavailable rule facts', () => {
    const data = { ...row('unavailable'), status: 'verified', verified_at: '2026-11-04T12:00:00Z' };
    expect(validateVerificationWriteResponse(verificationTarget('result', resultId), { data })).toBeUndefined();
    expect(data.verification_eligibility).toBe('unavailable');
    expect(() => validateVerificationWriteResponse(verificationTarget('result', resultId), { data: { ...data, verified_at: null } })).toThrow();
    expect(() => validateVerificationWriteResponse(verificationTarget('result', resultId), { data: { ...data, status: 'entered' } })).toThrow();
  });

  it.each([undefined, null, -1, 1.5, '1', Number.MAX_SAFE_INTEGER + 1])('refuses malformed whole-order count %s before acknowledgment', verified_count => {
    expect(() => validateVerificationWriteResponse(verificationTarget('order', orderId), { data: { verified_count, message: 'Synthetic summary' } })).toThrow();
  });
});
