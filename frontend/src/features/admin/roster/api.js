import { v2Api, v2ApiWithResponseValidation } from '@/lib/api/v2/client';
import { assertWriteRecoveryReadCurrent } from '@/lib/api/v2/writeUncertainty';
import { originalRosterReceipt, pageSize, reviewedRosterReceipt, rosterDutyType, rosterEntry, rosterMembership, rosterPage, rosterPractitioner, rosterTeam, rosterTeamCoverage, rosterTeamDraft, rosterTeamPreview, rosterUnit } from './model';

async function rosterList(operation, validRow, params, query, signal) {
  const options = { query: { limit: pageSize, ...query }, signal };
  const envelope = params ? await v2Api[operation](params, options) : await v2Api[operation](options);
  return rosterPage(envelope, validRow);
}

export const rosterApi = {
  units: (query, signal) => rosterList('getRosterUnits', row => rosterUnit(row, query.purpose), null, query, signal),
  dutyTypes: (department_id, query, signal) => rosterList('getRosterDutyTypes', row => rosterDutyType(row, department_id), { department_id }, query, signal),
  practitioners: (department_id, query, signal) => rosterList('getRosterPractitioners', rosterPractitioner, { department_id }, query, signal),
  teams: (department_id, query, signal) => rosterList('getRosterTeams', row => rosterTeam(row, department_id), { department_id }, query, signal),
  memberships: (department_id, query, signal) => rosterList('getRosterMemberships', row => rosterMembership(row, department_id), { department_id }, query, signal),
  async teamCoverage(department_id, team_shift_id, replacement_team_id, signal) {
    const response = await v2Api.getRosterTeamCoverage({ department_id, team_shift_id }, {
      query: replacement_team_id ? { replacement_team_id } : {}, signal,
    });
    return rosterTeamCoverage(response?.data, department_id, team_shift_id, replacement_team_id);
  },
  async teamDraft(department_id, team_shift_id, signal) {
    const response = await v2Api.getRosterTeamDraft({ department_id, team_shift_id }, { signal });
    return rosterTeamDraft(response?.data, department_id, team_shift_id);
  },
  async previewTeamPlan(department_id, plan, signal) {
    const response = await v2Api.postRosterTeamPlanPreview({ department_id }, plan, { signal });
    return rosterTeamPreview(response?.data);
  },
  entries: (department_id, query, signal) => rosterList('getRosterEntries', row => rosterEntry(row, department_id)
    && Date.parse(row.starts_at) < Date.parse(query.to) && Date.parse(row.ends_at) > Date.parse(query.from), { department_id }, { ...query, include_drafts: true }, signal),
  onDuty: (department_id, query, signal) => rosterList('getRosterOnDuty', row => rosterEntry(row, department_id) && row.status === 'published'
    && Date.parse(row.starts_at) <= Date.parse(query.at) && Date.parse(query.at) < Date.parse(row.ends_at), { department_id }, query, signal),
  async write(command, signal) {
    const validate = envelope => reviewedRosterReceipt(envelope?.data, command);
    const client = v2ApiWithResponseValidation(validate);
    const { action, departmentId, body, entryId } = command;
    const commands = {
      create_duty_type: client.postRosterDutyType,
      create_entry: client.postRosterEntry,
      publish: client.postRosterPublish,
      override_entry: client.postRosterEntryOverride,
      create_team: client.postRosterTeam,
      add_membership: client.postRosterMembership,
      end_membership: client.postRosterMembershipEnd,
      apply_team_plan: client.postRosterTeamPlanApply,
      cancel_team_draft: client.postRosterTeamDraftCancel,
      amend_team_coverage: client.postRosterTeamCoverageAmend,
    };
    const targetKey = { end_membership: 'membership_id', cancel_team_draft: 'team_shift_id', amend_team_coverage: 'team_shift_id' }[action] ?? 'entry_id';
    const params = { department_id: departmentId, ...(entryId ? { [targetKey]: entryId } : {}) };
    return validate(await commands[action](params, body, { signal }));
  },
  async receipt(department_id, client_request_id, signal, command) {
    const validate = envelope => command ? reviewedRosterReceipt(envelope?.data, command) : originalRosterReceipt(envelope?.data, department_id, client_request_id);
    const response = await v2ApiWithResponseValidation(validate).getRosterCommandReceipt({ department_id, client_request_id }, { signal });
    assertWriteRecoveryReadCurrent(response);
    return validate(response);
  },
};
