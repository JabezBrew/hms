// STATIC AUTHORING ONLY. Must execute against the future integrated real wire.
import { describe, expect, it } from 'vitest';
import { exactCatalogVersion, orderedDefinition, observedLabOrder, observedLabResult } from '../model';
import { captured, unknown, order, result } from './fixtures';

describe('recorded laboratory observation contract', () => {
  it.each(['1', '9007199254740993', '9223372036854775807'])('preserves exact decimal version %s without a numeric roundtrip', version => {
    const value = captured({ catalog_version: version, category: '', result_unit: null, name: ' '.repeat(3), specimen_type: 'x'.repeat(2048) });
    expect(orderedDefinition(value)).toEqual(value);
    expect(orderedDefinition(value).catalog_version).toBe(version);
  });
  it.each([1, 9007199254740992, null, '', '0', '-1', '+1', '01', '1.0', '1e3', ' 1', '9223372036854775808'])('refuses a nonexact or out-of-range version %s', version => {
    expect(exactCatalogVersion(version)).toBe(false);
    expect(() => orderedDefinition(captured({ catalog_version: version }))).toThrow('could not be confirmed');
  });
  it('accepts explicit all-null unknown without reconstructing it from current labels', () => {
    expect(orderedDefinition(unknown())).toEqual(unknown());
    const current = order(unknown()), observed = observedLabOrder(current);
    expect(observed.order_tests[0].test.name).toBe('Synthetic current label');
    expect(observed.order_tests[0].test.ordered_definition).toEqual(unknown());
  });
  it.each([undefined, null, {}, { ...unknown(), name: 'invented' }, { ...captured(), extra: null }, { ...captured(), category: undefined }, { ...captured(), state: 'current' }])('refuses malformed current evidence rather than converting it to unknown', value => {
    expect(() => orderedDefinition(value)).toThrow('could not be confirmed');
  });
  it.each(['not-a-date', '2025-02-29T12:00:00Z', '2026-01-01T24:00:00Z', '2026-01-01'])('refuses an invalid actual recording time %s', captured_at => {
    expect(() => orderedDefinition(captured({ captured_at }))).toThrow();
  });
  it('does not combine entered unit, clinical time or current aliases into recorded fields', () => {
    const recorded = captured({ name: '', category: '', result_unit: null });
    const observed = observedLabResult({ ...result(recorded), unit: 'actually-entered-unit', is_critical: true });
    expect(observed.test_name).toBe('');
    expect(observed.unit).toBe('actually-entered-unit');
    expect(observed.ordered_definition).toEqual(recorded);
    expect(observed.ordered_definition.captured_at).not.toBe(observed.entered_at);
    expect(observed.flag).toBe('critical');
    expect(observedLabResult(result()).flag).toBe('unassessed');
  });
});
