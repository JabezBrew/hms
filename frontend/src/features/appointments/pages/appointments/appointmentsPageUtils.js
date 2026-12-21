export const EMPTY_SELECT_VALUE = '__none__';
export const ANY_SERVICE_VALUE = '__any_service__';

export const todayIso = () => new Date().toISOString().slice(0, 10);

export function isoDateFromDate(date) {
  if (!date) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function dateFromIso(value) {
  if (!value) return undefined;
  return new Date(`${value}T00:00:00`);
}

export const initialSessionForm = () => ({
  name: '',
  clinic_id: '',
  service_id: '',
  mode: 'capacity_block',
  date: todayIso(),
  start_time: '08:00',
  end_time: '12:00',
  capacity: 20,
  slot_minutes: 30,
  allow_overbooking: false,
  overbook_limit: 0,
});

export const initialExceptionForm = () => ({
  session_id: '',
  date: todayIso(),
  start_time: '08:00',
  end_time: '12:00',
  reason: '',
});

const sessionTimeFormatter = new Intl.DateTimeFormat('en', {
  hour: '2-digit',
  minute: '2-digit',
  day: '2-digit',
  month: 'short',
});

export function formatDateTime(value, end) {
  if (!value) return 'Unscheduled';
  if (end) return sessionTimeFormatter.formatRange(new Date(value), new Date(end));
  return sessionTimeFormatter.format(new Date(value));
}

export function toUtcIso(date, time) {
  return new Date(`${date}T${time}:00`).toISOString();
}

// Rust computes remaining_capacity across the session's actual slots, including
// exceptions. The bounded exception list can add context, never grant capacity.
export function sessionOverview(sessions, exceptions) {
  const blockedBySession = new Map();
  const blockedByPractitioner = new Map();
  for (const exception of exceptions) {
    const index = exception.session_id ? blockedBySession : blockedByPractitioner;
    const key = exception.session_id || exception.practitioner_user_id;
    if (!key) continue;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(exception);
  }

  const overlaps = new Set();
  const latestByClinic = new Map();
  let remainingCapacity = 0;
  // The sessions endpoint orders by start time. Keep the furthest end time
  // per clinic to catch nested windows and exclude adjacent [start,end) pairs.
  const rows = sessions.map((session) => {
    const start = Date.parse(session.starts_at);
    const end = Date.parse(session.ends_at);
    const blocks = (exception) => {
      const from = Date.parse(exception.starts_at);
      const until = Date.parse(exception.ends_at);
      return session.mode === 'fixed_slot'
        ? from <= start && until >= end
        : from < end && until > start;
    };
    const blocked = Boolean(blockedBySession.get(session.id)?.some(blocks)
      || blockedByPractitioner.get(session.practitioner_user_id)?.some(blocks));
    if (session.is_active && !blocked) {
      remainingCapacity += Math.max(0, session.remaining_capacity || 0);
      if (session.clinic_id) {
        const prior = latestByClinic.get(session.clinic_id);
        if (prior && start < prior.end) {
          overlaps.add(prior.id);
          overlaps.add(session.id);
        }
        if (!prior || end > prior.end) latestByClinic.set(session.clinic_id, { id: session.id, end });
      }
    }
    return blocked ? { ...session, blocked, remaining_capacity: 0, overbook_remaining: 0 } : session;
  });
  return { remainingCapacity, rows, overlaps };
}

export function sessionStatus(session) {
  if (!session?.is_active) return 'cancelled';
  if (session.blocked) return 'blocked';
  if ((session.remaining_capacity || 0) > 0) return 'open';
  if ((session.overbook_remaining || 0) > 0) return 'overbook';
  return 'no availability';
}

export function statusClass(status) {
  switch (status) {
    case 'open':
      return 'badge-chronicle-emerald';
    case 'overbook':
      return 'badge-chronicle-amber';
    case 'no availability':
    case 'blocked':
      return 'badge-chronicle-rose';
    default:
      return 'bg-muted text-muted-foreground';
  }
}
