const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function orderReadyForResultEntry(order) {
  return ['specimen_collected', 'result_entered'].includes(order?.v2_status ?? order?.status);
}

export function resultEntrySpecimens(order) {
  if (!uuid.test(order?.id) || !uuid.test(order?.patient_id) || !Array.isArray(order?.specimens)) return [];

  const seen = new Set();
  const candidates = [];
  for (const specimen of order.specimens) {
    if (!uuid.test(specimen?.id)) continue;
    if (seen.has(specimen.id)) return [];
    seen.add(specimen.id);
    if (specimen.order_id === order.id && specimen.patient_id === order.patient_id
      && ['collected', 'received'].includes(specimen.status)) {
      candidates.push(specimen);
    }
  }
  return candidates;
}

export function specimenSelectionCurrent(originalOrder, currentOrder, selectedId, selectedExplicitly) {
  if (currentOrder?.id !== originalOrder.id || currentOrder.patient_id !== originalOrder.patient_id
    || !orderReadyForResultEntry(currentOrder)) return false;

  const current = resultEntrySpecimens(currentOrder);
  return (selectedExplicitly || current.length === 1) && current.some(specimen => specimen.id === selectedId);
}
