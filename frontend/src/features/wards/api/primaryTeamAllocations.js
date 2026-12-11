import { v2Api } from '@/lib/api/v2/client';
import { acknowledgeWriteResponse, copyWriteResponseMetadata, markWriteResponseUncertain } from '@/lib/api/v2/writeUncertainty';
import { validId } from '@/features/admissions/moves/model';

const version = value => Number.isSafeInteger(value) && value > 0;
const time = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const validTeam = value => validId(value?.unit_id) && typeof value.unit_name === 'string';
const allocation = value => typeof value?.enabled === 'boolean' && version(value.version)
  && validId(value.configured_by_user_id) && time(value.configured_at);
const invalid = () => new Error('The allocation evidence could not be confirmed.');
const reviewedFields = ['client_request_id', 'unit_id', 'expected_unit_version', 'expected_allocation_version', 'enabled'];

function validReceipt(value, wardId, actorId, requestId, input) {
  const reviewed = value?.reviewed_input;
  if (value?.ward_id !== wardId || value.recorded_by_user_id !== actorId || !time(value.recorded_at)
    || !validTeam(value.team) || !allocation(value.allocation) || (value.previous !== null && !allocation(value.previous))
    || reviewed?.client_request_id !== requestId || reviewed.unit_id !== value.team.unit_id
    || !version(reviewed.expected_unit_version) || typeof reviewed.enabled !== 'boolean' || reviewed.enabled !== value.allocation.enabled
    || reviewed.expected_allocation_version !== (value.previous?.version ?? null)
    || (input && reviewedFields.some(field => reviewed[field] !== input[field]))) throw invalid();
  return value;
}

export class AllocationUnconfirmedError extends Error {
  constructor() { super('The allocation result is unknown. Check the original request.'); this.name = 'AllocationUnconfirmedError'; }
}

export const teamAllocationApi = {
  async list(wardId, query, { signal } = {}) {
    const reply = await v2Api.getWardPrimaryTeamAllocations({ ward_id: wardId }, { query, signal });
    if (!Array.isArray(reply?.data) || reply.data.length > query.limit || typeof reply.page?.has_next !== 'boolean'
      || (reply.page.has_next && (typeof reply.page.next_cursor !== 'string' || !reply.page.next_cursor || reply.page.next_cursor === query.cursor))
      || reply.data.some(row => !validTeam(row?.team) || !version(row.unit_version) || typeof row.eligible !== 'boolean'
        || !time(row.created_at) || (row.allocation !== null && !allocation(row.allocation)))) throw invalid();
    return reply;
  },
  async write(wardId, actorId, input, { signal } = {}) {
    let reply;
    try {
      reply = await v2Api.postWardPrimaryTeamAllocation({ ward_id: wardId }, input, { signal });
      const saved = validReceipt(reply?.data, wardId, actorId, input.client_request_id, input);
      acknowledgeWriteResponse(reply);
      return saved;
    } catch (error) {
      if (error.status >= 400 && error.status < 500 && error.data?.error?.code !== 'primary_team_allocation_write_unconfirmed') throw error;
      markWriteResponseUncertain(reply || error);
      throw copyWriteResponseMetadata(new AllocationUnconfirmedError(), reply || error);
    }
  },
  async original(wardId, actorId, requestId, { signal } = {}) {
    const response = await v2Api.getWardPrimaryTeamAllocationReceipt({ ward_id: wardId, request_id: requestId }, { signal });
    return { response, receipt: validReceipt(response?.data, wardId, actorId, requestId) };
  },
};
