export const STREAMS = {
  dashboard: {
    event: 'dashboard.projection_freshness', channelName: /^facility:[A-Za-z0-9_-]{12}:dashboard$/,
    entityType: 'dashboard_projection', field: 'generated_at',
  },
  notifications: { event: 'notifications.summary_updated', channelName: /^facility:[A-Za-z0-9_-]{12}:notifications$/ },
  ward_board: {
    event: 'ward_board.projection_freshness', channelName: /^facility:[A-Za-z0-9_-]{12}:ward_board$/,
    targetParam: 'ward_id', entityType: 'ward_board_projection',
  },
  laboratory: {
    event: 'laboratory.order_status_summary_updated', channelName: /^facility:[A-Za-z0-9_-]{12}:laboratory$/,
    targetParam: 'order_id', entityType: 'laboratory_order_summary', field: 'status',
  },
};
export const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const WARD_TASK = 'ward_board.task_state_changed';
const WARD_QUEUE = 'ward_board.queue_status_updated';
const QUEUE_FIELDS = ['open_tasks', 'overdue', 'next_nursing_task_due_at', 'last_updated'];
const TASK_FIELDS = ['status', ...QUEUE_FIELDS];
const LAB_STATUSES = new Set(['ordered', 'specimen_collected', 'result_entered', 'verified', 'cancelled']);

function entityType(channel, event) {
  if (channel === 'ward_board') {
    if (event === WARD_TASK) return 'ward_board_task';
    if (event === WARD_QUEUE) return 'ward_board_projection';
  }
  return event === STREAMS[channel].event ? STREAMS[channel].entityType : null;
}

export function currentFrame(value, channel, facilityId) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let message;
  try {
    message = JSON.parse(value);
  } catch {
    return null;
  }
  const payload = message?.payload;
  const stream = STREAMS[channel];
  if (message?.message_type !== 'delta' || typeof message.channel_name !== 'string'
    || !stream.channelName.test(message.channel_name) || payload?.facility_id !== facilityId) return null;
  const expectedType = entityType(channel, payload.event_type);
  if (!expectedType && payload.event_type !== stream.event) return null;
  // The exact ward/order is bound during upgrade. An event never chooses a
  // different target. Older shell hints may omit entity metadata entirely.
  if ((stream.targetParam || Object.hasOwn(payload, 'entity_id')) && payload.entity_id !== facilityId) return null;
  if (expectedType && (stream.targetParam || Object.hasOwn(payload, 'entity_type'))
    && payload.entity_type !== expectedType) return null;
  return message;
}

function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value)) return false;
  // Reject impossible dates that Date.parse would silently roll into the next month.
  const instant = new Date(value);
  return Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 19) === value.slice(0, 19);
}

function validWardPatch({ event_type: event, patch, occurred_at: at, changed_fields: fields }) {
  const task = event === WARD_TASK;
  if (!task && event !== WARD_QUEUE) return false;
  const expected = task ? TASK_FIELDS : QUEUE_FIELDS;
  return fields.length === expected.length && expected.every((key, index) => fields[index] === key)
    && Object.keys(patch).length === (task ? 8 : 6)
    && typeof patch.admission_key === 'string' && /^[a-f0-9]{64}$/.test(patch.admission_key)
    && Number.isSafeInteger(patch.placement_revision) && patch.placement_revision >= 0
    && Number.isSafeInteger(patch.open_tasks) && patch.open_tasks >= 0
    && Number.isSafeInteger(patch.overdue) && patch.overdue >= 0 && patch.overdue <= patch.open_tasks
    && (patch.open_tasks === 0 ? patch.next_nursing_task_due_at === null : timestamp(patch.next_nursing_task_due_at))
    && patch.last_updated === at
    && (!task || (typeof patch.task_id === 'string' && UUID.test(patch.task_id)
      && ['open', 'completed', 'cancelled'].includes(patch.status)));
}

// Only the seven metadata fields, a predecessor and a channel-specific patch
// are accepted. Extra fields, including clinical values, never reach the cache.
export function validRealtimePatch(channel, payload, facilityId) {
  if (!Object.hasOwn(STREAMS, channel) || channel === 'notifications'
    || typeof facilityId !== 'string' || !UUID.test(facilityId)
    || payload?.facility_id !== facilityId || payload.entity_id !== facilityId) return false;
  const { patch, changed_fields: fields } = payload;
  const expectedType = entityType(channel, payload.event_type);
  if (!expectedType || payload.entity_type !== expectedType || Object.keys(payload).length !== 9
    || !Number.isSafeInteger(payload.previous_version) || payload.previous_version <= 0
    || !Number.isSafeInteger(payload.version) || payload.version <= payload.previous_version
    || !timestamp(payload.occurred_at) || !Array.isArray(fields)
    || !patch || typeof patch !== 'object' || Array.isArray(patch)) return false;
  if (channel === 'ward_board') return validWardPatch(payload);
  if (fields.length !== 1 || fields[0] !== STREAMS[channel].field || Object.keys(patch).length !== 1) return false;
  if (channel === 'dashboard') return patch.generated_at === payload.occurred_at;
  return channel === 'laboratory' && LAB_STATUSES.has(patch.status);
}
