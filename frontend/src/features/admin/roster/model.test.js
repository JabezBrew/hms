import { describe, expect, it } from 'vitest';
import { classifyRosterWriteScope } from '@/lib/api/v2/rosterWriteScopes';
import { initialRosterDays, originalRosterReceipt, reviewedRosterReceipt, rosterPage, rosterTeamCoverage, rosterUnit, rosterWindow, utcInstant } from './model';

const departmentId = '00000000-0000-4000-9000-000000000001';
const entryId = '00000000-0000-4000-9000-000000000002';
const requestId = '00000000-0000-4000-9000-000000000003';
const dutyId = '00000000-0000-4000-9000-000000000004';
const practitionerId = '00000000-0000-4000-9000-000000000005';
const instant = '2026-12-11T00:00:00Z';

describe('roster input and receipt contracts', () => {
  it('uses an exact UTC half-open period including the chosen last day', () => {
    expect(rosterWindow('2026-12-01', '2026-12-31')).toEqual({ from: '2026-12-01T00:00:00.000Z', to: '2027-01-01T00:00:00.000Z' });
    expect(rosterWindow('2026-12-01', '2027-01-01')).toBeNull();
    expect(rosterWindow('2026-12-02', '2026-12-01')).toBeNull();
    expect(initialRosterDays(Date.parse('2026-12-28T23:59:59Z'))).toEqual(['2026-12-28', '2027-01-03']);
    expect(utcInstant('2026-02-29T01:00')).toBeNull();
  });

  it('accepts only department rows matching the requested read or management audience', () => {
    const unit = { id: departmentId, name: 'Synthetic department', can_view: true, can_manage: false };
    const envelope = { data: [unit], page: { has_next: false } };
    expect(rosterPage(envelope, row => rosterUnit(row, 'view')).rows).toEqual([unit]);
    expect(() => rosterPage(envelope, row => rosterUnit(row, 'manage'))).toThrow();
    expect(() => rosterPage({ ...envelope, data: [unit, unit] }, row => rosterUnit(row, 'view'))).toThrow();
    expect(() => rosterPage({ ...envelope, page: { has_next: true } }, row => rosterUnit(row, 'view'))).toThrow();
  });

  it('rejects a receipt for another unit, UUID or publication version', () => {
    const entry = { id: entryId, department_id: departmentId, duty_type_id: dutyId, duty_type_name: 'Synthetic duty', duty_type_category: 'ward',
      practitioner_id: practitionerId, practitioner_name: 'Synthetic clinician', starts_at: '2026-12-10T22:00:00Z', ends_at: instant,
      status: 'published', published_at: instant, version: 2, source: 'manual' };
    const receipt = { client_request_id: requestId, department_id: departmentId, recorded_at: instant, result: { action: 'publish', entries: [entry] } };
    const command = { departmentId, action: 'publish', body: { client_request_id: requestId, entries: [{ id: entryId, version: 1 }] } };
    expect(reviewedRosterReceipt(receipt, command)).toEqual(receipt);
    expect(() => originalRosterReceipt(receipt, dutyId, requestId)).toThrow();
    expect(() => originalRosterReceipt(receipt, departmentId, entryId)).toThrow();
    expect(() => reviewedRosterReceipt(receipt, { ...command, body: { ...command.body, entries: [{ id: entryId, version: 2 }] } })).toThrow();
    expect(() => reviewedRosterReceipt({ ...receipt, result: { ...receipt.result, entries: [entry, entry] } }, command)).toThrow();
  });

  it('requires a complete reviewed replacement team and exact effective revision in its receipt', () => {
    const teamShiftId = '00000000-0000-4000-9000-000000000006';
    const teamId = '00000000-0000-4000-9000-000000000007';
    const membershipId = '00000000-0000-4000-9000-000000000008';
    const member = { practitioner_id: practitionerId, practitioner_name: 'Synthetic practitioner', membership_id: membershipId };
    const entry = {
      id: entryId, department_id: departmentId, duty_type_id: dutyId, duty_type_name: 'Synthetic duty', duty_type_category: 'ward',
      practitioner_id: practitionerId, practitioner_name: member.practitioner_name,
      starts_at: instant, ends_at: '2026-12-11T03:00:00Z', status: 'published', published_at: instant, version: 2,
      source: 'amendment', team_shift: { id: teamShiftId, team_id: teamId, team_name: 'Relief team', roster_date: '2026-12-11' },
    };
    const snapshot = { team_shift_id: teamShiftId, revision: 2, entries: [entry],
      replacement: { team_id: teamId, team_name: 'Relief team', members: [member] } };
    expect(rosterTeamCoverage(snapshot, departmentId, teamShiftId, teamId)).toBe(snapshot);
    expect(() => rosterTeamCoverage({ ...snapshot, entries: [entry, { ...entry, id: membershipId }] },
      departmentId, teamShiftId, teamId)).toThrow();
    const receipt = { client_request_id: requestId, department_id: departmentId, recorded_at: instant,
      result: { action: 'amend_team_coverage', team_shift_id: teamShiftId, revision: 2, effective_at: instant, entries: [entry] } };
    const command = { departmentId, action: 'amend_team_coverage', entryId: teamShiftId,
      body: { client_request_id: requestId, expected_revision: 1, replacement_team_id: teamId, members: [member] } };
    expect(reviewedRosterReceipt(receipt, command)).toBe(receipt);
    expect(() => reviewedRosterReceipt(receipt, { ...command, body: { ...command.body, expected_revision: 0 } })).toThrow();
    expect(() => reviewedRosterReceipt(receipt, { ...command, body: { ...command.body, replacement_team_id: departmentId } })).toThrow();
    expect(() => reviewedRosterReceipt({ ...receipt, result: { ...receipt.result, effective_at: '2026-12-11T00:01:00Z' } }, command)).toThrow();
    const route = `/api/v2/admin/department-rosters/${departmentId}/team-coverage/${teamShiftId}`;
    expect(classifyRosterWriteScope(route, 'GET')).toEqual({ excludeRead: true });
    expect(classifyRosterWriteScope(`${route}/amend`, 'POST')).toEqual({
      primary: departmentId, retryTemplate: 'POST /api/v2/admin/department-rosters/:id/team-coverage/:id/amend',
    });
  });

  it('excludes a mutable schedule from recovery and binds the exact original request', () => {
    const path = `/api/v2/admin/department-rosters/${departmentId}`;
    expect(classifyRosterWriteScope(`${path}/entries/${entryId}`, 'GET')).toEqual({ excludeRead: true });
    expect(classifyRosterWriteScope(`${path}/entries/${entryId}/override`, 'POST')).toEqual({
      primary: departmentId, retryTemplate: 'POST /api/v2/admin/department-rosters/:id/entries/:id/override',
    });
    expect(classifyRosterWriteScope(`${path}/commands/${requestId}`, 'GET').receiptRequestId).toBe(requestId);
  });
});
