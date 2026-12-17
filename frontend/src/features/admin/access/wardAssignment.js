import { v2Api } from '@/lib/api/v2/client';
import { acknowledgeWriteResponse, markWriteResponseUncertain } from '@/lib/api/v2/writeUncertainty';
import { systemApi } from '@/shared/api/system';
import { invalidateWardBoardAssignmentState, wardKeys } from '@/features/wards/hooks/useWardQueries';
import { validId } from '../organization/model';
import { AppointmentUnconfirmedError } from './api';
import { APPOINTMENT_PAGE_SIZE, appointmentChoicePage, staffChoice } from './authorityAppointment';
import { canAssignServices } from './permissionAssignment';

const query = cursor => ({ limit: APPOINTMENT_PAGE_SIZE, ...(cursor ? { cursor } : {}) });
const unavailable = () => new Error('Ward staff choices could not be verified.');
const unconfirmed = () => new AppointmentUnconfirmedError('ward assignment', 'the ward staff list');

export async function practitioners(cursor, search, { signal }) {
  const result = await v2Api.getAdminPractitioners({
    query: { ...query(cursor), is_active: true, ...(search ? { search } : {}) }, signal,
  });
  return appointmentChoicePage(result, row => {
    if (!validId(row?.id) || row.is_active !== true) throw unavailable();
    return { ...staffChoice(row), id: row.id, label: row.display_name + ' · ' + row.employee_id };
  });
}

export async function wards(cursor, _search, { signal }) {
  const result = await v2Api.getAdminStaffWardOptions({ query: query(cursor), signal });
  return appointmentChoicePage(result, row => {
    if (!validId(row?.id) || !row.name || !row.code) throw unavailable();
    return { id: row.id, label: row.name + ' · ' + row.code, active: true };
  });
}

export async function roles(_cursor, _search, { signal }) {
  const result = await v2Api.getWardStaffRoles({ query: { show_inactive: false }, signal });
  if (!Array.isArray(result?.data) || result.data.length > 100 || result.page?.has_next !== false) throw unavailable();
  const rows = result.data.map(row => {
    if (row?.is_active !== true || !row.code || !row.name) throw unavailable();
    return { id: row.code, label: row.name };
  });
  return { rows, next: null };
}

export const wardAssignmentApi = {
  async confirmChoices({ staff, ward, role, search, staffCursor, wardCursor }, { user, signal }) {
    const [people, units, options, profile] = await Promise.all([
      practitioners(staffCursor, search, { signal }), wards(wardCursor, '', { signal }),
      roles(null, '', { signal }), systemApi.getDeploymentCapabilities({ signal }),
    ]);
    const matches = (list, selected) => list.rows.some(item => item.id === selected.id
      && item.label === selected.label && item.userId === selected.userId);
    if (!canAssignServices(user) || user.id === staff.userId || profile.facility_id !== user.accessContext.facility_id
      || profile.features?.wards !== true || !matches(people, staff) || !matches(units, ward) || !matches(options, role)) {
      throw new Error('A ward or staff record changed. Review your choices again.');
    }
  },
  async create({ body, staff }, { signal }) {
    let response;
    try {
      response = await v2Api.postWardStaffAssignment(body, { signal });
      const saved = response?.data;
      if (!validId(saved?.id) || saved.practitioner_id !== body.practitioner_id || saved.user_id !== staff.userId
        || saved.ward_id !== body.ward_id || saved.role_code !== body.role_code || saved.is_active !== true
        || saved.is_primary !== body.is_primary) throw unconfirmed();
      acknowledgeWriteResponse(response);
      return saved;
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      const code = error.data?.error?.code;
      // The API commits before reading the saved assignment back.
      const readbackFailed = error.status === 409 && code === 'ward_staff_assignment_create_failed';
      if (error.status >= 400 && error.status < 500 && !readbackFailed && !code?.endsWith('_write_unconfirmed')) {
        throw new Error('Check the ward, practitioner and any existing assignments.');
      }
      markWriteResponseUncertain(response || error);
      throw unconfirmed();
    }
  },
  invalidate(client, saved) {
    invalidateWardBoardAssignmentState(client);
    return Promise.all([wardKeys.staffAssignments(), wardKeys.detail(saved.ward_id)]
      .map(queryKey => client.invalidateQueries({ queryKey })));
  },
};
