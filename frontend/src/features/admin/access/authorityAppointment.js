import { hasFreshPasskey } from '@/features/auth/model';
import { userHasCapability } from '@/shared/lib/access';
import { serverClock } from '@/shared/lib/serverClock';
import { validId } from '../organization/model';

export const AUTHORITY_CAPABILITY = 'admin.authority.manage';
export const APPOINTMENT_PAGE_SIZE = 25;

export const hasAppointmentAccess = user => user?.accessContext?.features?.includes('admin') === true
  && userHasCapability(user, AUTHORITY_CAPABILITY);

export function sameAppointmentAuthority(before, after) {
  const previous = before?.accessContext;
  const current = after?.accessContext;
  return Boolean(hasAppointmentAccess(before) && hasAppointmentAccess(after)
    && before.id && before.id === after.id && before.email && before.email === after.email
    && before.facilityCode && before.facilityCode === after.facilityCode
    && previous.facility_id && previous.facility_id === current.facility_id
    && previous.active_profile && previous.active_profile === current.active_profile
    && Number.isSafeInteger(previous.session_version) && previous.session_version === current.session_version
    && Number.isSafeInteger(previous.permission_version) && previous.permission_version === current.permission_version);
}

export function freshAppointmentProof(user) {
  const security = user.accessContext.auth_security;
  return security?.passkey_enrolled === true && security.privileged_actions_allowed === true
    && hasFreshPasskey(security.session_assurance);
}

export function appointmentProofBudget(value) {
  if (!hasFreshPasskey(value?.assurance)) return 0;
  const clock = serverClock(value);
  return clock ? Math.min(clock.tokenRemaining(), clock.remaining(value.password_fresh_until),
    clock.remaining(value.assurance.expires_at)) : 0;
}

const text = value => typeof value === 'string' && value.trim().length > 0;
const time = value => typeof value === 'string' ? Date.parse(value) : NaN;
const unavailable = () => new Error('Current appointment choices could not be confirmed.');

export function positionChoice(row) {
  if (!validId(row?.id) || !validId(row.org_unit_id) || !text(row.org_unit_name)
    || !text(row.code) || !text(row.title) || !['active', 'inactive'].includes(row.status)) throw unavailable();
  return { id: row.id, label: `${row.title} (${row.code})`, title: row.title,
    unitId: row.org_unit_id, unitName: row.org_unit_name, active: row.status === 'active' };
}

export function staffChoice(row) {
  if (!validId(row?.user_id) || !text(row.display_name)) throw unavailable();
  return { id: row.user_id, userId: row.user_id, label: row.display_name, active: true };
}

export function appointmentChoicePage(envelope, project) {
  const { data, page } = envelope ?? {};
  if (!Array.isArray(data) || data.length > APPOINTMENT_PAGE_SIZE
    || page?.limit !== APPOINTMENT_PAGE_SIZE || typeof page.has_next !== 'boolean'
    || (page.has_next ? !text(page.next_cursor) || page.next_cursor.length > 4096 : page.next_cursor !== null)) throw unavailable();
  const rows = data.map(project);
  if (new Set(rows.map(row => row.id)).size !== rows.length) throw unavailable();
  return { rows: rows.filter(row => row.active), next: page.next_cursor };
}

function utcInstant(value) {
  if (!value) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error('Enter a valid date and time in UTC.');
  const timestamp = time(`${value}:00Z`);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 16) !== value) {
    throw new Error('Enter a valid date and time in UTC.');
  }
  return new Date(timestamp).toISOString();
}

export function appointmentInput({ position, staff, type, start, end }) {
  if (!position?.active || !staff?.active) throw new Error('Choose a position and a staff member.');
  const appointmentType = type.trim();
  if (!appointmentType || new TextEncoder().encode(appointmentType).length > 48) throw new Error('Enter an appointment type of up to 48 bytes.');
  const startsAt = utcInstant(start);
  const endsAt = utcInstant(end);
  if (endsAt && startsAt && time(endsAt) <= time(startsAt)) throw new Error('End time must be after start time.');
  return { position_id: position.id, user_id: staff.userId, appointment_type: appointmentType, starts_at: startsAt, ends_at: endsAt };
}

export function appointmentMatches(value, { body }) {
  return validId(value?.id) && value.position_id === body.position_id && value.user_id === body.user_id
    && value.appointment_type === body.appointment_type && value.status === 'active'
    && Number.isFinite(time(value.starts_at)) && Number.isFinite(time(value.created_at))
    && (body.starts_at === null || time(value.starts_at) === time(body.starts_at))
    && (body.ends_at === null ? value.ends_at === null : time(value.ends_at) === time(body.ends_at));
}
