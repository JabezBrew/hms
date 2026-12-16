import { validRealtimePatch } from '@/hooks/websocket/realtimeDelta';
import { mapOrderStatusFromV2, mapOrderStatusToV2 } from '@/lib/api/laboratory';
import { copyObservationAdmission, observationAdmissionIdentity, OBSERVATION_GENERATION } from '../ordered-definition/readScope';

const progression = ['ordered', 'specimen_collected', 'result_entered', 'verified'];

function canAdvance(previous, next) {
  const index = progression.indexOf(previous);
  return index >= 0 && previous !== 'verified'
    && (next === 'cancelled' || progression.indexOf(next) > index);
}

function currentData(client, queryKey) {
  if (queryKey[0] !== 'laboratory' || queryKey[1] !== 'orders'
    || queryKey.at(-1)?.laboratory_observation !== OBSERVATION_GENERATION) return null;
  const query = client.getQueryCache().find({ queryKey, exact: true });
  const state = query?.state;
  return query?.isActive() && state.status === 'success' && state.fetchStatus === 'idle'
    && !state.isInvalidated ? state.data : null;
}

function statusSummary(row, status) {
  // Render the same status as the HTTP adapter. Never merge wire content
  // into a clinical row, or retain an obsolete legacy display label.
  const { status_display: _oldLabel, ...rest } = row;
  return copyObservationAdmission(row, { ...rest, v2_status: status, status: mapOrderStatusFromV2(status) });
}

function updatedPage(page, row, status, filter) {
  const filterStatus = filter && filter !== 'all' ? mapOrderStatusToV2(filter) : null;
  if (filter && filter !== 'all' && filterStatus !== row.v2_status) return null;
  const evict = filterStatus && filterStatus !== status;
  const next = { ...page, results: evict
    ? page.results.filter(item => item !== row)
    : page.results.map(item => item === row ? statusSummary(item, status) : item) };
  if (evict) {
    for (const key of ['count', 'total']) {
      if (Number.isSafeInteger(next[key])) next[key] = Math.max(0, next[key] - 1);
    }
  }
  return copyObservationAdmission(page, next);
}

// The authorized socket pins the order, verifies sequence continuity and
// rechecks the live session. The frame itself contains no order/patient ID.
// Query key hashes alone never establish which observations are current.
export function applyLabOrderStatus(client, { detailKey, worklistKey, order, orderId, facilityId }, delta) {
  if (!orderId || order?.id !== orderId || !validRealtimePatch('laboratory', delta, facilityId)) return false;
  const { status } = delta.patch;
  if (!canAdvance(order.v2_status, status)) return false;

  const owner = observationAdmissionIdentity(order)?.owner;
  if (!owner || typeof detailKey?.[2] !== 'string' || detailKey[2].toLowerCase() !== orderId
    || worklistKey?.[2] !== 'paginated-list' || worklistKey.at(-1)?.request_scope !== detailKey.at(-1)?.request_scope
    || currentData(client, detailKey) !== order) return false;
  const page = currentData(client, worklistKey);
  const lease = observationAdmissionIdentity(page);
  if (lease?.owner !== owner || !Array.isArray(page.results)) return false;
  const matches = page.results.filter(item => item?.id === orderId);
  const [row] = matches;
  if (matches.length !== 1 || observationAdmissionIdentity(row) !== lease
    || !order.patient_id || row.patient_id !== order.patient_id || row.v2_status !== order.v2_status) return false;

  const next = updatedPage(page, row, status, worklistKey[3]?.filters?.status);
  if (!next) return false;
  client.setQueriesData({ queryKey: worklistKey, exact: true }, () => next,
    { updatedAt: client.getQueryState(worklistKey).dataUpdatedAt });
  // One delta may span collection, result entry and cancellation. Only
  // the authorized detail read can establish specimens and verification rules.
  void client.invalidateQueries({ queryKey: detailKey, exact: true });
  return true;
}
