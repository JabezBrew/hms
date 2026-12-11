import { v2Api } from '@/lib/api/v2/client';

export { visitsApi, triageApi } from '@/lib/api/visits'

export async function getTriageAssignmentStaff(cursor, signal) {
  const limit = 25;
  const { data, page } = await v2Api.getStaffDirectory({ query: { cursor, limit }, signal });
  if (!Array.isArray(data) || data.length > limit || !page || typeof page.has_next !== 'boolean'
    || (page.has_next && (!data.length || typeof page.next_cursor !== 'string' || !page.next_cursor || page.next_cursor === cursor))
    || data.some((member) => typeof member?.user_id !== 'string' || !member.user_id || typeof member.display_name !== 'string')
    || new Set(data.map((member) => member.user_id)).size !== data.length) {
    throw new Error('Staff directory could not be loaded.');
  }
  return {
    data: data.map(({ user_id, display_name, position, employee_id }) => ({ user_id, display_name, position, employee_id })),
    nextCursor: page.has_next ? page.next_cursor : null,
  };
}
