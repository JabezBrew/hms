import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { inputDigest } from '../model';
import { hasPublishedChemistryDraft, parsePrice, prepareValues, priceInput, publishedChemistryDraft, publishedRangeCitation, verifyValuesReceipt } from './model';

const actor = '12345678-1234-4234-8234-123456789abc';
const requestId = '12345678-1234-4234-8234-123456789abd';
const subject = '12345678-1234-4234-8234-123456789abe';
const before = { kind: 'test', subject_id: subject, version: '9007199254740993', values: { list_price: null, reference_ranges: [] } };
const range = { label: ' Method revision 2 ', lower: null, upper: '0.0001', unit: 'U/L', source_citation: ' Local method note, page 5 ' };
const proposed = { client_request_id: requestId, expected_version: before.version,
  values: { list_price: parsePrice('0'), reference_ranges: [range] }, reason: ' Reviewed ' };

function receipt(command) {
  return { id: '12345678-1234-4234-8234-123456789abf', client_request_id: requestId, input_digest: command.digest,
    reviewed_input: command.input.input, before, after: { ...before, version: '9007199254740994', values: command.input.input.values },
    changed: true, recorded_at: '2026-12-10T12:00:00Z', recorded_by_user_id: actor };
}
beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => vi.unstubAllGlobals());

describe('reviewed catalogue values', () => {
  it('offers an RCPA draft only for an exact supported test with an entered facility assay', () => {
    expect(hasPublishedChemistryDraft('Urine Sodium')).toBe(false);
    expect(() => publishedChemistryDraft('Sodium', '')).toThrow();
    expect(publishedChemistryDraft('Sodium', 'Local indirect ISE method')).toMatchObject({
      lower: '135', upper: '145', unit: 'mmol/L', source_citation: expect.stringContaining('RCPA Manual, Table 6'),
    });
    expect(publishedChemistryDraft('Chloride', 'Local assay').label).toContain('(draft)');
  });
  it('retains the applicability of a published draft through catalogue review', async () => {
    const details = { reference: 'RCPA Manual, Table 6, applicable entry', assay: 'Local assay', specimen: 'Serum', population: 'Adults' };
    expect(() => publishedRangeCitation({ ...details, assay: '' })).toThrow();
    const source_citation = publishedRangeCitation(details);
    const values = { ...proposed.values, reference_ranges: [{ ...range, source_citation }] };
    const command = await prepareValues(before, { ...proposed, values }, actor);
    expect(command.input.input.values.reference_ranges[0].source_citation).toBe('RCPA Manual, Table 6, applicable entry. Assay: Local assay. Specimen: Serum. Population: Adults.');
  });
  it('preserves zero prices and exact authored thresholds, units, citation and versions', async () => {
    expect(parsePrice('')).toBeNull();
    expect(priceInput(parsePrice('0'))).toBe('0.00');
    expect(priceInput(parsePrice('99999999.99'))).toBe('99999999.99');
    expect(() => parsePrice('0.001')).toThrow();
    const command = await prepareValues(before, proposed, actor);
    expect(command.input.input.reason).toBe('Reviewed');
    expect(command.input.input.values.reference_ranges).toEqual([{ ...range, label: 'Method revision 2', source_citation: 'Local method note, page 5' }]);
    const original = receipt(command);
    await expect(verifyValuesReceipt(original, { requestId, actorId: actor, command })).resolves.toBe(original);
  });

  it('refuses reversed, missing, duplicate, uncited and panel ranges', async () => {
    const badInputs = [
      [{ ...range, lower: '0.0100' }],
      [{ ...range, upper: null }],
      [{ ...range, source_citation: '' }],
      [range, { ...range, label: range.label.trim() }],
    ];
    for (const reference_ranges of badInputs) {
      await expect(prepareValues(before, { ...proposed, values: { ...proposed.values, reference_ranges } }, actor)).rejects.toThrow();
    }
    await expect(prepareValues({ ...before, kind: 'panel' }, proposed, actor)).rejects.toThrow();
  });

  it('refuses inconsistent original resulting values and different reviewed intentions', async () => {
    const command = await prepareValues(before, proposed, actor);
    const original = receipt(command);
    await expect(verifyValuesReceipt({ ...original, after: { ...original.after, version: '9007199254740993' } },
      { requestId, actorId: actor })).rejects.toThrow();
    const reviewed_input = { ...original.reviewed_input, reason: 'Different review' };
    await expect(verifyValuesReceipt({ ...original, reviewed_input }, { requestId, actorId: actor })).rejects.toThrow();
    const input_digest = await inputDigest({ kind: before.kind, subject_id: subject, input: reviewed_input });
    await expect(verifyValuesReceipt({ ...original, reviewed_input, input_digest }, { requestId, actorId: actor, command })).rejects.toThrow();
  });
});
