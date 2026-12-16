import { notifyManager } from '@tanstack/react-query';
import { UUID, validRealtimePatch } from '@/hooks/websocket/realtimeDelta';
import { taskRoutingKnown } from '@/features/nursing/records/taskRouting';

// setQueriesData restarts the polling timer. Repeated queue patches must
// not postpone the next full check of alerts, placements and medications.
export function wardSnapshotInterval(interval) {
  if (typeof interval !== 'number' || interval <= 0) return interval;
  return ({ state }) => {
    if (!state.data?.queue_last_updated || state.fetchStatus !== 'idle' || state.status !== 'success') return interval;
    return Math.min(interval, Math.max(1, state.dataUpdatedAt + interval - Date.now()));
  };
}

// Resolve the opaque row aliases on the bounded HTTP page. Delivery stays
// synchronous, with no opportunity for a scope switch during a cache patch.
export async function withAdmissionKeys(board) {
  if (!globalThis.crypto?.subtle || !board?.results?.length) return board;
  const encoder = new TextEncoder();
  try {
    const results = await Promise.all(board.results.map(async (row) => {
      if (!UUID.test(row?.admission_id)) return row;
      const hash = await crypto.subtle.digest('SHA-256', encoder.encode(row.admission_id.toLowerCase()));
      const key = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
      return { ...row, admission_key: key };
    }));
    return { ...board, results };
  } catch {
    // Missing crypto support never blocks an authorized read.
    return board;
  }
}

function ready(query) {
  return query?.state.status === 'success' && query.state.fetchStatus === 'idle' && !query.state.isInvalidated;
}

function patchTasks(data, row, patch) {
  if (!patch.task_id || data?.patient_id !== row.patient_id || !data.tasks_complete
    || data.task_scope !== 'authorized_service_wards' || !Array.isArray(data.tasks)) return null;
  const matches = data.tasks.filter(task => task.id === patch.task_id);
  const [task] = matches;
  if (matches.length !== 1 || !taskRoutingKnown(task) || task.service_ward_id !== row.ward_id
    || task.patient_id !== row.patient_id || task.admission_case_id !== row.admission_id
    || (task.status !== 'open' && task.status !== patch.status)) return null;
  return {
    ...data,
    tasks: data.tasks.map(item => item !== task ? item : {
      ...item, status: patch.status, urgency: patch.status === 'open' ? 'pending' : patch.status,
    }),
  };
}

function replaceData(client, query, data) {
  // This status update does not renew the HTTP read's freshness budget.
  client.setQueriesData({ queryKey: query.queryKey, exact: true, type: 'active' },
    () => data, { updatedAt: query.state.dataUpdatedAt });
}

function refreshQuery(client, query) {
  const active = query.isActive();
  const match = { queryKey: query.queryKey, exact: true, type: active ? 'active' : 'inactive' };
  // A closed drawer must not offer stale actions while reopening.
  if (!query.getObserversCount()) {
    client.removeQueries(match);
    return;
  }
  // An initial GET can absorb an invalidation without fetching newer data.
  if (query.state.fetchStatus === 'fetching' && (!active || !query.state.data)) void client.cancelQueries(match);
  void client.invalidateQueries(active ? match : { ...match, refetchType: 'none' });
}

export function supportsQueuePatch(filters) {
  return UUID.test(filters.ward_id ?? filters.ward) && filters.scope !== 'all' && !filters.monitoring_filter
    && (!filters.view || filters.view === 'by-patient') && (!filters.sort || filters.sort === 'admitted');
}

function matchesQueueTransition(row, patch) {
  // The server can represent a single terminal decision, a single insertion,
  // or a change in overdue counts. A newer HTTP page may have landed first.
  const before = row.open_nursing_task_count;
  const overdue = row.overdue_nursing_task_count;
  if (!Number.isSafeInteger(before) || !Number.isSafeInteger(overdue)) return false;
  if (patch.task_id && patch.status !== 'completed' && patch.status !== 'cancelled') return false;
  if (patch.open_tasks === before) {
    return patch.next_nursing_task_due_at === row.next_nursing_task_due_at && patch.overdue >= overdue;
  }
  return patch.task_id ? patch.open_tasks === before - 1 && patch.overdue >= overdue - 1
    : patch.open_tasks === before + 1 && patch.overdue >= overdue;
}

export function applyWardDelta(client, { boardKey, detailKey, ward, facility, filters }, delta) {
  // Task changes can alter attention ordering, filter membership and cursors.
  if (!supportsQueuePatch(filters) || !validRealtimePatch('ward_board', delta, facility)) return false;
  const cache = client.getQueryCache();
  const board = cache.find({ queryKey: boardKey, exact: true, type: 'active' });
  if (!ready(board)) return false;
  const page = board.state.data;
  const patch = delta.patch;
  if (!Array.isArray(page?.results) || page.summary || page.cursor_missing
    || Date.parse(page.queue_last_updated ?? page.last_updated) > Date.parse(patch.last_updated)) return false;
  const matches = page.results.filter(row => row.admission_key === patch.admission_key);
  const [row] = matches;
  if (matches.length !== 1 || row.ward_id !== ward || row.placement_revision !== patch.placement_revision
    || !row.patient_id || !row.admission_id || row.tasks?.length || !matchesQueueTransition(row, patch)) return false;

  // The Rust list has counters only. The drawer is a different, more tightly
  // authorized query. Never synthesize a missing task or infer a completion.
  const drawer = cache.find({ queryKey: detailKey(row), exact: true });
  const active = drawer?.isActive();
  const detail = active && ready(drawer) && patchTasks(drawer.state.data, row, patch);
  if (active && !detail) return false;
  const next = {
    ...row,
    open_nursing_task_count: patch.open_tasks,
    open_task_count: patch.open_tasks,
    open_tasks_count: patch.open_tasks,
    overdue_nursing_task_count: patch.overdue,
    overdue_task_count: patch.overdue,
    overdue_tasks: patch.overdue,
    next_nursing_task_due_at: patch.next_nursing_task_due_at,
  };
  // getBoardSummary derives counts from the visible rows. A per-admission
  // count must never be used as a total for the entire ward.
  notifyManager.batch(() => {
    replaceData(client, board, {
      ...page,
      // Clinical handover covers more than tasks. Retain its own snapshot age.
      last_updated: page.last_updated ?? page.generated_at ?? new Date(board.state.dataUpdatedAt).toISOString(),
      queue_last_updated: patch.last_updated,
      results: page.results.map(item => item === row ? next : item),
    });
    if (active) replaceData(client, drawer, detail);
    else if (drawer) refreshQuery(client, drawer);
  });
  return true;
}

// The socket watches a bounded task window. An ordinary HTTP read can still
// detect a change outside it. Reconcile only affected cached drawers.
export function reconcileWardDrawers(client, boardKey, detailKey, page) {
  const previous = client.getQueryState(boardKey);
  if (previous?.isInvalidated || !previous?.data?.results?.length || !Array.isArray(page?.results)) return;
  const rows = new Map(page.results.map(row => [row.admission_id, row]));
  for (const before of previous.data.results) {
    if (!before.patient_id || !before.admission_id) continue;
    const after = rows.get(before.admission_id);
    if (!after || after.patient_id !== before.patient_id) continue;
    if (after.ward_id === before.ward_id && after.placement_revision === before.placement_revision
      && after.open_nursing_task_count === before.open_nursing_task_count
      && after.overdue_nursing_task_count === before.overdue_nursing_task_count
      && after.next_nursing_task_due_at === before.next_nursing_task_due_at) continue;
    const drawer = client.getQueryCache().find({ queryKey: detailKey(after), exact: true });
    if (drawer) refreshQuery(client, drawer);
  }
}

export function refreshWard(client, { boardKey, detailKey, ward }) {
  const board = client.getQueryCache().find({ queryKey: boardKey, exact: true, type: 'active' });
  if (!board) return;
  const rows = board.state.data?.results ?? [];
  for (const row of rows) {
    if (row.ward_id !== ward || !row.patient_id || !row.admission_id) continue;
    const queryKey = detailKey(row);
    if (!client.getQueryState(queryKey)) continue;
    const drawer = client.getQueryCache().find({ queryKey, exact: true });
    if (drawer) refreshQuery(client, drawer);
  }
  refreshQuery(client, board);
}
