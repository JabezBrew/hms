import { describe, expect, it } from 'vitest';
import { chronicleWriteTarget } from '../chronicleWriteTarget';

const admission = { patient_id: 'p', admission_id: 'a', encounter_id: 'e' };
const current = { id: 'e', patient_id: 'p', admission_id: 'a', status: 'in-progress' };

describe('Chronicle documentation and order destination', () => {
  it('uses the exact active admission encounter', () => {
    expect(chronicleWriteTarget('p', current, admission)).toBe(current);
  });

  it('allows an active outpatient encounter without an admission', () => {
    const outpatient = { ...current, admission_id: null };
    expect(chronicleWriteTarget('p', outpatient, null)).toBe(outpatient);
  });

  it.each([
    [null, null],
    [current, null],
    [{ ...current, patient_id: 'other' }, admission],
    [{ ...current, ended_at: '2026-12-01' }, admission],
    [{ ...current, status: 'completed' }, admission],
    [{ ...current, admission_link_ambiguous: true }, admission],
    [current, { ...admission, discharged_at: '2026-12-01' }],
    [current, { ...admission, admission_id: 'previous' }],
    [current, { ...admission, encounter_id: 'previous' }],
    [current, { ...admission, patient_id: 'other' }],
  ])('never binds a write to a closed, missing or contradictory context %#', (encounter, active) => {
    expect(chronicleWriteTarget('p', encounter, active)).toBeNull();
  });
});
