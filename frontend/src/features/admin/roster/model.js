export const dutyCategories = {
  clinic: 'Clinic', ward: 'Ward', on_call: 'On call', theatre: 'Theatre', admin: 'Administration',
};

export const pageSize = 25;
const day = 86_400_000;
const timeFormatter = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', dateStyle: 'medium', timeStyle: 'short' });
export const shiftTime = instant => timeFormatter.format(new Date(instant));

export function utcField(now = new Date()) {
  return now.toISOString().slice(0, 16);
}

export function utcInstant(field) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(field)) return null;
  const date = new Date(`${field}:00Z`);
  return Number.isFinite(+date) && utcField(date) === field ? date.toISOString() : null;
}

export function rosterWindow(from, through) {
  const start = utcInstant(`${from}T00:00`);
  const lastDay = utcInstant(`${through}T00:00`);
  if (!start || !lastDay) return null;
  const end = Date.parse(lastDay) + day;
  const span = end - Date.parse(start);
  return span > 0 && span <= 31 * day ? { from: start, to: new Date(end).toISOString() } : null;
}

export function initialRosterDays(now = Date.now()) {
  return [new Date(now).toISOString().slice(0, 10), new Date(now + 6 * day).toISOString().slice(0, 10)];
}

export const validRosterId = value => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const name = value => typeof value === 'string' && Boolean(value.trim());
const objectId = value => validRosterId(value?.id);
const exactTime = (first, second) => Date.parse(first) === Date.parse(second);

function unavailable() {
  return new Error('The roster response could not be confirmed.');
}

export function rosterPage(envelope, validRow) {
  const rows = envelope?.data;
  const page = envelope?.page;
  if (!Array.isArray(rows) || rows.length > pageSize || rows.some(row => !validRow(row))
    || new Set(rows.map(row => row.id)).size !== rows.length || typeof page?.has_next !== 'boolean'
    || (page.has_next && (!name(page.next_cursor) || page.next_cursor.length > 4096))) throw unavailable();
  return { rows, cursor: page.has_next ? page.next_cursor : null };
}

export const rosterUnit = (row, purpose) => objectId(row) && name(row.name)
  && typeof row.can_view === 'boolean' && typeof row.can_manage === 'boolean'
  && (purpose === 'manage' ? row.can_manage : row.can_view);
export const rosterPractitioner = row => objectId(row) && name(row.display_name);
export const rosterDutyType = (row, departmentId) => objectId(row) && row.department_id === departmentId
  && name(row.code) && name(row.name) && Object.hasOwn(dutyCategories, row.category);
const calendarDate = value => typeof value === 'string' && Boolean(utcInstant(`${value}T00:00`));
export const rosterTeam = (row, departmentId) => objectId(row) && row.department_id === departmentId
  && name(row.code) && name(row.name);
export const rosterMembership = (row, departmentId) => objectId(row) && row.department_id === departmentId
  && (row.team_id === null || validRosterId(row.team_id)) && validRosterId(row.practitioner_id)
  && name(row.practitioner_name) && calendarDate(row.effective_from)
  && (row.effective_through === null || (calendarDate(row.effective_through) && row.effective_through >= row.effective_from))
  && Number.isSafeInteger(row.version) && row.version >= 1;
const teamShift = shift => objectId(shift) && validRosterId(shift.team_id) && name(shift.team_name) && calendarDate(shift.roster_date);
const skippedShift = shift => validRosterId(shift?.duty_type_id) && calendarDate(shift.roster_date)
  && (shift.line === null || (Number.isInteger(shift.line) && shift.line >= 2));
const reviewedMember = member => validRosterId(member?.membership_id) && validRosterId(member.practitioner_id) && name(member.practitioner_name);
export function rosterTeamPreview(value) {
  if (!Array.isArray(value?.slots) || !Array.isArray(value.skipped) || value.slots.length > 100 || value.skipped.length > 100
    || value.skipped.some(row => !skippedShift(row))
    || value.slots.some(slot => !validRosterId(slot?.team_id) || !name(slot.team_name)
      || !validRosterId(slot?.duty_type_id) || !name(slot.duty_type_name) || !calendarDate(slot.roster_date)
      || !timestamp(slot.starts_at) || !timestamp(slot.ends_at) || Date.parse(slot.ends_at) <= Date.parse(slot.starts_at)
      || !Array.isArray(slot.members) || !slot.members.length || slot.members.length > 25
      || slot.members.some(member => !reviewedMember(member))
      || new Set(slot.members.map(member => member.practitioner_id)).size !== slot.members.length)
    || value.slots.reduce((n, slot) => n + slot.members.length, 0) > 100
    || new Set(value.slots.map(slot => `${slot.roster_date}:${slot.duty_type_id}`)).size !== value.slots.length) throw unavailable();
  return value;
}

export const rosterEntry = (row, departmentId) => objectId(row) && row.department_id === departmentId
  && validRosterId(row.duty_type_id) && name(row.duty_type_name) && Object.hasOwn(dutyCategories, row.duty_type_category)
  && validRosterId(row.practitioner_id) && name(row.practitioner_name)
  && timestamp(row.starts_at) && timestamp(row.ends_at) && Date.parse(row.starts_at) < Date.parse(row.ends_at)
  && Number.isSafeInteger(row.version) && row.version >= 1
  && (row.team_shift ? ['generated', 'imported', 'amendment'].includes(row.source) && teamShift(row.team_shift) : ['manual', 'override'].includes(row.source))
  && (row.status === 'draft' ? row.published_at === null : row.status === 'published' && timestamp(row.published_at));

export function rosterTeamDraft(value, departmentId, teamShiftId) {
  if (!validRosterId(teamShiftId) || value?.team_shift_id !== teamShiftId
    || !Array.isArray(value.entries) || value.entries.length === 0 || value.entries.length > 25
    || value.entries.some(row => !rosterEntry(row, departmentId) || row.team_shift?.id !== teamShiftId || row.status !== 'draft')
    || new Set(value.entries.map(row => row.id)).size !== value.entries.length) throw unavailable();
  return value;
}

function publishedTeamRows(rows, departmentId, shiftId) {
  if (!validRosterId(shiftId) || !Array.isArray(rows) || !rows.length || rows.length > 25) return false;
  const first = rows[0];
  return rows.every(row => rosterEntry(row, departmentId) && row.status === 'published'
      && row.team_shift?.id === shiftId && row.team_shift.team_id === first.team_shift.team_id
      && row.duty_type_id === first.duty_type_id && exactTime(row.starts_at, first.starts_at) && exactTime(row.ends_at, first.ends_at))
    && new Set(rows.map(row => row.id)).size === rows.length
    && new Set(rows.map(row => row.practitioner_id)).size === rows.length;
}

export function rosterTeamCoverage(value, departmentId, shiftId, replacementId) {
  if (value?.team_shift_id !== shiftId || !publishedTeamRows(value.entries, departmentId, shiftId)
    || !Number.isSafeInteger(value.revision) || value.revision < 0) throw unavailable();
  const replacement = value.replacement;
  if (replacementId ? !replacement || replacement.team_id !== replacementId || !name(replacement.team_name)
    || !Array.isArray(replacement.members) || !replacement.members.length || replacement.members.length > 25
    || replacement.members.some(member => !reviewedMember(member))
    || new Set(replacement.members.map(member => member.practitioner_id)).size !== replacement.members.length
    : replacement !== null) throw unavailable();
  return value;
}

export function originalRosterReceipt(value, departmentId, requestId) {
  if (!validRosterId(requestId) || value?.client_request_id !== requestId || !validRosterId(departmentId)
    || value.department_id !== departmentId || !timestamp(value.recorded_at)) throw unavailable();
  const saved = value.result;
  const validResult = {
    create_duty_type: () => rosterDutyType(saved.duty_type, departmentId),
    create_entry: () => rosterEntry(saved.entry, departmentId) && saved.entry.status === 'draft',
    publish: () => Array.isArray(saved.entries) && saved.entries.length > 0 && saved.entries.length <= 100
      && saved.entries.every(row => rosterEntry(row, departmentId) && row.status === 'published')
      && new Set(saved.entries.map(row => row.id)).size === saved.entries.length,
    override_entry: () => rosterEntry(saved.entry, departmentId) && saved.entry.status === 'published' && saved.entry.source === 'override',
    create_team: () => rosterTeam(saved.team, departmentId),
    add_membership: () => rosterMembership(saved.membership, departmentId) && saved.membership.version === 1,
    end_membership: () => rosterMembership(saved.membership, departmentId) && calendarDate(saved.membership.effective_through),
    amend_team_coverage: () => publishedTeamRows(saved.entries, departmentId, saved.team_shift_id)
      && Number.isSafeInteger(saved.revision) && saved.revision >= 1 && timestamp(saved.effective_at)
      && saved.entries.every(row => row.source === 'amendment' && row.version === saved.revision
        && exactTime(row.starts_at, saved.effective_at)),
    cancel_team_draft: () => Boolean(rosterTeamDraft(saved, departmentId, saved.team_shift_id)),
    apply_team_plan: () => Array.isArray(saved.entries) && saved.entries.length > 0 && saved.entries.length <= 100
      && saved.entries.every(row => rosterEntry(row, departmentId) && row.team_shift && row.status === 'draft')
      && new Set(saved.entries.map(row => row.id)).size === saved.entries.length
      && Array.isArray(saved.skipped) && saved.skipped.length <= 100 && saved.skipped.every(skippedShift),
  };
  if (!Object.hasOwn(validResult, saved?.action) || !validResult[saved.action]()) throw unavailable();
  return value;
}

export function reviewedRosterReceipt(value, { departmentId, action, body, entryId }) {
  const receipt = originalRosterReceipt(value, departmentId, body.client_request_id);
  const saved = receipt.result;
  if (saved.action !== action) throw unavailable();
  const expected = {
    create_duty_type: () => saved.duty_type.code === body.code && saved.duty_type.name === body.name && saved.duty_type.category === body.category,
    create_entry: () => saved.entry.duty_type_id === body.duty_type_id && saved.entry.practitioner_id === body.practitioner_id
      && exactTime(saved.entry.starts_at, body.starts_at) && exactTime(saved.entry.ends_at, body.ends_at),
    publish: () => body.entries.length === saved.entries.length && body.entries.every(item => saved.entries.some(row => row.id === item.id && row.version === item.version + 1)),
    override_entry: () => saved.entry.id === entryId && saved.entry.practitioner_id === body.practitioner_id && saved.entry.version === body.expected_version + 1,
    create_team: () => saved.team.code === body.code && saved.team.name === body.name,
    add_membership: () => saved.membership.team_id === body.team_id && saved.membership.practitioner_id === body.practitioner_id
      && saved.membership.effective_from === body.effective_from && saved.membership.effective_through === body.effective_through,
    end_membership: () => saved.membership.id === entryId && saved.membership.version === body.expected_version + 1
      && saved.membership.effective_through === body.effective_through,
    apply_team_plan: () => matchesReviewedPlan(saved, body),
    amend_team_coverage: () => saved.team_shift_id === entryId && saved.revision === body.expected_revision + 1
      && body.members.length === saved.entries.length
      && saved.entries.every(row => row.team_shift.team_id === body.replacement_team_id
        && body.members.some(member => member.practitioner_id === row.practitioner_id && member.practitioner_name === row.practitioner_name)),
    cancel_team_draft: () => saved.team_shift_id === entryId && saved.entries.length === body.entries.length
      && body.entries.every(entry => saved.entries.some(row => row.id === entry.id && row.version === entry.version)),
  };
  if (!expected[action]()) throw unavailable();
  return receipt;
}

function matchesReviewedPlan(saved, body) {
  const source = body.plan.kind === 'csv' ? 'imported' : 'generated';
  const { slots, skipped } = rosterTeamPreview(body.reviewed);
  const matches = (row, slot, member) => row.source === source && row.team_shift.team_id === slot.team_id
    && row.team_shift.roster_date === slot.roster_date && row.duty_type_id === slot.duty_type_id
    && row.practitioner_id === member.practitioner_id && row.practitioner_name === member.practitioner_name
    && exactTime(row.starts_at, slot.starts_at) && exactTime(row.ends_at, slot.ends_at);
  return saved.entries.length === slots.reduce((count, slot) => count + slot.members.length, 0)
    && slots.every(slot => slot.members.every(member => saved.entries.some(row => matches(row, slot, member))))
    && saved.skipped.length === skipped.length
    && saved.skipped.every((row, index) => row.line === skipped[index].line
      && row.duty_type_id === skipped[index].duty_type_id && row.roster_date === skipped[index].roster_date);
}
